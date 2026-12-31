use super::{create_migration_backup, Connection, Context, Path, Result};
use rusqlite::Transaction;

// Kept for v35 upgrades and rollback compatibility. The host never dispatches
// or recovers work from the legacy group ledger.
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
