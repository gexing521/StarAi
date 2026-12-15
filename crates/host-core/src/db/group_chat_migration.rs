use super::{create_migration_backup, Connection, Context, Path, Result};
use rusqlite::Transaction;

fn column_exists(tx: &Transaction<'_>, table: &str, column: &str) -> Result<bool> {
    let exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        rusqlite::params![table, column],
        |row| row.get(0),
    )?;
    Ok(exists)
}

pub(crate) fn initialize(tx: &Transaction<'_>) -> Result<()> {
    if !column_exists(tx, "sessions", "session_kind")? {
        tx.execute_batch(
            "ALTER TABLE sessions ADD COLUMN session_kind TEXT NOT NULL DEFAULT 'direct'
             CHECK (session_kind IN ('direct', 'employee', 'group'));",
        )?;
    }
    if !column_exists(tx, "sessions", "employee_id")? {
        tx.execute_batch("ALTER TABLE sessions ADD COLUMN employee_id TEXT;")?;
    }
    if !column_exists(tx, "sessions", "group_config_json")? {
        tx.execute_batch("ALTER TABLE sessions ADD COLUMN group_config_json TEXT;")?;
    }
    Ok(())
}

/// v35 adds AI Employee 1-on-1 (`employee`) and multi-employee Group Chat
/// (`group`) metadata columns to `sessions`. All pre-existing rows default to
/// `direct` with NULL employee/group metadata.
fn migrate_v34_to_v35_tx(tx: &Transaction<'_>) -> Result<()> {
    initialize(tx)?;
    tx.pragma_update(None, "user_version", 35i64)?;
    Ok(())
}

pub(crate) fn migrate(conn: &Connection, path: &Path) -> Result<()> {
    let backup = create_migration_backup(conn, path, 34)?;
    let tx = conn.unchecked_transaction()?;
    migrate_v34_to_v35_tx(&tx)?;
    tx.commit().with_context(|| {
        format!(
            "commit schema v34 to v35 migration; backup {} remains",
            backup.display()
        )
    })?;
    Ok(())
}
