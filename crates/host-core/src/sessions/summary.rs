//! One shared projection for the session inventory, detail and search.
use super::SessionSummary;
use crate::db::ms_to_ts;
use serde_json::Value;

pub(crate) const SUMMARY_SELECT: &str =
    "SELECT s.id, s.title, s.last_seq, p.path, s.model_id, s.provider_id, s.mode,
            s.thinking_level, s.permission_mode, s.updated_at, s.created_at,
            (s.session_kind = 'direct' AND EXISTS (
              SELECT 1 FROM task_runs r
              JOIN scheduled_tasks t ON t.id = r.task_id
              WHERE r.session_id = s.id
                AND COALESCE(json_extract(t.config_json, '$.targetSessionId'), '') != s.id
            )) AS scheduled_run,
            s.fast_mode, s.session_kind, s.employee_id, s.group_config_json,
            (SELECT json_extract(value_json, '$') FROM kv
             WHERE ns = 'canvas.session.v1' AND key = s.id) AS canvas_id";

pub(crate) fn summary_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SessionSummary> {
    let session_kind: Option<String> = row.get("session_kind").ok();
    let employee_id: Option<String> = row.get("employee_id").ok().flatten();
    let group_config: Option<Value> = row
        .get::<_, Option<String>>("group_config_json")
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str(&raw).ok());
    Ok(SessionSummary {
        id: row.get(0)?,
        title: row.get(1)?,
        message_count: row.get(2)?,
        project_path: row.get(3)?,
        model_id: row.get(4)?,
        provider_id: row.get(5)?,
        mode: row.get(6)?,
        thinking_level: row.get(7)?,
        permission_mode: row.get(8)?,
        updated_at: ms_to_ts(row.get(9)?),
        created_at: ms_to_ts(row.get(10)?),
        scheduled_run: row.get("scheduled_run")?,
        canvas_id: row.get("canvas_id")?,
        fast_mode: row.get("fast_mode")?,
        worktree: None,
        session_kind: session_kind.or_else(|| Some("direct".into())),
        employee_id,
        group_config,
    })
}
