use super::{
    create_migration_backup, now_ms, Connection, Context, Database, OptionalExtension, Path,
    Result, Value,
};
use rusqlite::{params, Transaction};
use serde_json::json;

const GROUP_RUNS_DDL: &str = r#"
CREATE TABLE IF NOT EXISTS group_runs (
  session_id      TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  run_id          TEXT NOT NULL,
  seq             INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL CHECK (status IN ('running', 'paused', 'waiting', 'completed', 'failed', 'stopped')),
  request_id      TEXT,
  config_key      TEXT NOT NULL,
  state_json      TEXT NOT NULL,
  resume_json     TEXT,
  waiting_json    TEXT,
  tool_state_json TEXT,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_runs_status ON group_runs(status);
"#;

pub(crate) fn initialize(tx: &Transaction<'_>) -> Result<()> {
    tx.execute_batch(GROUP_RUNS_DDL)?;
    Ok(())
}

/// v36 adds the durable `group_runs` ledger so group run state, task boards,
/// waiting-user owners, resumable cursors, and tool replay guards survive app
/// restarts and enforce `run_id` fencing across concurrent sends/edits.
fn migrate_v35_to_v36_tx(tx: &Transaction<'_>) -> Result<()> {
    initialize(tx)?;
    tx.pragma_update(None, "user_version", 36i64)?;
    Ok(())
}

pub(crate) fn migrate(conn: &Connection, path: &Path) -> Result<()> {
    let backup = create_migration_backup(conn, path, 35)?;
    let tx = conn.unchecked_transaction()?;
    migrate_v35_to_v36_tx(&tx)?;
    tx.commit().with_context(|| {
        format!(
            "commit schema v35 to v36 migration; backup {} remains",
            backup.display()
        )
    })?;
    Ok(())
}

fn valid_status(status: &str) -> bool {
    matches!(
        status,
        "running" | "paused" | "waiting" | "completed" | "failed" | "stopped"
    )
}

fn parse_optional_json(raw: Option<String>) -> Option<Value> {
    raw.and_then(|s| serde_json::from_str::<Value>(&s).ok())
}

fn row_to_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let session_id: String = row.get(0)?;
    let run_id: String = row.get(1)?;
    let seq: i64 = row.get(2)?;
    let status: String = row.get(3)?;
    let request_id: Option<String> = row.get(4)?;
    let config_key: String = row.get(5)?;
    let state_raw: String = row.get(6)?;
    let resume_raw: Option<String> = row.get(7)?;
    let waiting_raw: Option<String> = row.get(8)?;
    let tool_state_raw: Option<String> = row.get(9)?;
    let updated_at: i64 = row.get(10)?;

    let state = serde_json::from_str::<Value>(&state_raw).unwrap_or_else(|_| json!({}));
    Ok(json!({
        "sessionId": session_id,
        "runId": run_id,
        "seq": seq,
        "status": status,
        "requestId": request_id,
        "configKey": config_key,
        "state": state,
        "resume": parse_optional_json(resume_raw),
        "waiting": parse_optional_json(waiting_raw),
        "toolState": parse_optional_json(tool_state_raw),
        "updatedAt": updated_at,
    }))
}

impl Database {
    /// Convert any group run left in `running` from a crashed previous process
    /// into a settled `paused` record with `notice = "interrupted"`.
    pub fn group_run_recover_stale(&self) -> Result<usize> {
        let mut stmt = self.conn.prepare(
            "SELECT session_id, run_id, seq, state_json, resume_json FROM group_runs WHERE status = 'running'",
        )?;
        let stale: Vec<(String, String, i64, String, Option<String>)> = stmt
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);

        if stale.is_empty() {
            return Ok(0);
        }

        let now = now_ms();
        let tx = self.conn.unchecked_transaction()?;
        let mut count = 0usize;
        for (session_id, run_id, seq, state_raw, resume_raw) in stale {
            let mut state = serde_json::from_str::<Value>(&state_raw).unwrap_or_else(|_| json!({}));
            let resumable = resume_raw.is_some();
            if let Some(obj) = state.as_object_mut() {
                obj.insert("running".to_string(), json!(false));
                obj.insert("activeSpeakerIds".to_string(), json!([]));
                obj.insert("queuedSpeakerIds".to_string(), json!([]));
                obj.insert("notice".to_string(), json!("interrupted"));
                obj.insert("resumable".to_string(), json!(resumable));
                obj.insert("seq".to_string(), json!(seq + 1));
                obj.insert("updatedAt".to_string(), json!(now));
                obj.remove("retrying");
            }
            let updated_state = serde_json::to_string(&state)?;
            let next_resume = resume_raw.and_then(|raw| {
                let mut v = serde_json::from_str::<Value>(&raw).ok()?;
                if let Some(obj) = v.as_object_mut() {
                    obj.insert("state".to_string(), state.clone());
                }
                serde_json::to_string(&v).ok()
            });
            tx.execute(
                "UPDATE group_runs
                 SET status = 'paused', seq = ?1, state_json = ?2, resume_json = ?3, updated_at = ?4
                 WHERE session_id = ?5 AND run_id = ?6 AND status = 'running'",
                params![seq + 1, updated_state, next_resume, now, session_id, run_id],
            )?;
            count += 1;
        }
        tx.commit()?;
        Ok(count)
    }

    pub fn group_run_get(&self, session_id: &str) -> Result<Option<Value>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT session_id, run_id, seq, status, request_id, config_key,
                    state_json, resume_json, waiting_json, tool_state_json, updated_at
             FROM group_runs WHERE session_id = ?1",
        )?;
        stmt.query_row(params![session_id], row_to_value)
            .optional()
            .context("query group_runs")
    }

    pub fn group_run_list_active_or_resumable(&self) -> Result<Vec<Value>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT session_id, run_id, seq, status, request_id, config_key,
                    state_json, resume_json, waiting_json, tool_state_json, updated_at
             FROM group_runs
             WHERE status IN ('running', 'paused', 'waiting')
             ORDER BY updated_at DESC
             LIMIT 200",
        )?;
        let rows = stmt
            .query_map([], row_to_value)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Persist a group run snapshot with atomic `run_id` and monotonic `seq` fencing.
    /// Returns `Ok(false)` when a newer run or higher sequence number already owns the row.
    pub fn group_run_upsert(
        &self,
        session_id: &str,
        run_id: &str,
        seq: i64,
        status: &str,
        request_id: Option<&str>,
        config_key: &str,
        state: &Value,
        resume: Option<&Value>,
        waiting: Option<&Value>,
        tool_state: Option<&Value>,
        allow_replace: bool,
    ) -> Result<bool> {
        if !valid_status(status) {
            return Err(super::anyhow!("invalid group run status: {status}"));
        }
        let now = now_ms();
        let state_json = serde_json::to_string(state)?;
        let resume_json = resume.map(serde_json::to_string).transpose()?;
        let waiting_json = waiting.map(serde_json::to_string).transpose()?;
        let tool_state_json = tool_state.map(serde_json::to_string).transpose()?;

        let tx = self.conn.unchecked_transaction()?;
        let existing: Option<(String, i64)> = tx
            .query_row(
                "SELECT run_id, seq FROM group_runs WHERE session_id = ?1",
                params![session_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;

        if let Some((cur_run_id, cur_seq)) = existing {
            if cur_run_id != run_id && !allow_replace {
                return Ok(false);
            }
            if cur_run_id == run_id && seq < cur_seq {
                return Ok(false);
            }
        }

        tx.execute(
            "INSERT INTO group_runs (
               session_id, run_id, seq, status, request_id, config_key,
               state_json, resume_json, waiting_json, tool_state_json, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(session_id) DO UPDATE SET
               run_id = excluded.run_id,
               seq = excluded.seq,
               status = excluded.status,
               request_id = excluded.request_id,
               config_key = excluded.config_key,
               state_json = excluded.state_json,
               resume_json = excluded.resume_json,
               waiting_json = excluded.waiting_json,
               tool_state_json = excluded.tool_state_json,
               updated_at = excluded.updated_at",
            params![
                session_id,
                run_id,
                seq,
                status,
                request_id,
                config_key,
                state_json,
                resume_json,
                waiting_json,
                tool_state_json,
                now
            ],
        )?;
        tx.commit()?;
        Ok(true)
    }

    pub fn group_run_delete(&self, session_id: &str) -> Result<bool> {
        let changed = self.conn.execute(
            "DELETE FROM group_runs WHERE session_id = ?1",
            params![session_id],
        )?;
        Ok(changed > 0)
    }
}
