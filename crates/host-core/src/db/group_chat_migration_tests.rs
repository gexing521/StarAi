use super::{Database, SCHEMA_VERSION};
use rusqlite::Connection;
use serde_json::json;
use tempfile::tempdir;

#[test]
fn v34_database_migrates_to_v35_preserving_existing_sessions_and_group_config() {
    let dir = tempdir().unwrap();
    let db_path = dir.path().join("pi.sqlite");
    {
        let db = Database::open(&db_path).unwrap();
        let created = crate::sessions::create_session(
            &db,
            Some("Legacy chat".into()),
            Some("agent".into()),
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(created.session_kind.as_deref(), Some("direct"));
    }

    // Downgrade schema to simulate a real v34 DB (without v35 columns)
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys = OFF;
             ALTER TABLE sessions DROP COLUMN session_kind;
             ALTER TABLE sessions DROP COLUMN employee_id;
             ALTER TABLE sessions DROP COLUMN group_config_json;
             PRAGMA user_version = 34;
             PRAGMA foreign_keys = ON;",
        )
        .unwrap();
    }

    let migrated = Database::open(&db_path).unwrap();
    let version: i64 = migrated
        .conn()
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .unwrap();
    assert_eq!(version, SCHEMA_VERSION);

    let list = crate::sessions::list_sessions(&migrated).unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].session_kind.as_deref(), Some("direct"));

    // A v35 client could still have persisted a group identity. Preserve it
    // when opening the database, even though new sessions are direct-only.
    let group_cfg = json!({"memberIds": ["pm", "eng"], "mode": "handoff"});
    migrated
        .conn()
        .execute(
            "UPDATE sessions SET session_kind = 'group', group_config_json = ?1 WHERE id = ?2",
            rusqlite::params![group_cfg.to_string(), list[0].id],
        )
        .unwrap();
    drop(migrated);
    let reopened = Database::open(&db_path).unwrap();
    let row = crate::sessions::session_summary(&reopened, &list[0].id)
        .unwrap()
        .unwrap();
    assert_eq!(row.session_kind.as_deref(), Some("group"));
    assert_eq!(row.group_config, Some(group_cfg));
}
