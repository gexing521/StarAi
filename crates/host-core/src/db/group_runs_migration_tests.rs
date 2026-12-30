use super::{Database, SCHEMA_VERSION};
use rusqlite::Connection;
use serde_json::json;

#[test]
fn v35_database_migrates_to_v36_and_preserves_inert_ledger() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("pi.sqlite");

    // Seed a fresh DB, then downgrade to v35 without the `group_runs` table.
    {
        let db = Database::open(&db_path).unwrap();
        let conn = db.conn();
        conn.execute(
            "INSERT INTO sessions (id, title, mode, session_kind, group_config_json, created_at, updated_at)
             VALUES ('g1', 'Team', 'agent', 'group', '{\"memberIds\":[\"a\",\"b\"],\"mode\":\"handoff\"}', 100, 100)",
            [],
        )
        .unwrap();
        conn.execute_batch("DROP TABLE IF EXISTS group_runs;")
            .unwrap();
        conn.pragma_update(None, "user_version", 35i64).unwrap();
    }

    // Reopen triggers v35 -> v36 migration cleanly without losing the group session.
    {
        let db = Database::open(&db_path).unwrap();
        let version: i64 = db
            .conn()
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        assert_eq!(version, SCHEMA_VERSION);

        let title: String = db
            .conn()
            .query_row("SELECT title FROM sessions WHERE id = 'g1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(title, "Team");

        db.conn().execute(
            "INSERT INTO group_runs (session_id,run_id,status,config_key,state_json,resume_json,updated_at)
             VALUES ('g1','run-1','running','k','{}','{}',300)",
            [],
        ).unwrap();
    }
    {
        let db = Database::open(&db_path).unwrap();
        // No recovery, dispatch, rewrites or cursor deletion on startup.
        let row: (String, i64, String) = db
            .conn()
            .query_row(
                "SELECT status,updated_at,resume_json FROM group_runs WHERE session_id = 'g1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(row, ("running".into(), 300, "{}".into()));
    }

    // Deleting the session cascades cleanly.
    {
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        conn.execute("DELETE FROM sessions WHERE id = 'g1'", [])
            .unwrap();
        let remaining: i64 = conn
            .query_row("SELECT COUNT(*) FROM group_runs", [], |r| r.get(0))
            .unwrap();
        assert_eq!(remaining, 0);
    }
}

#[test]
fn retired_employee_and_group_chats_keep_history_and_only_fork_as_direct() {
    use crate::sessions::{self, ForkSessionResult, UiMessage};
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open_in_dir(dir.path()).unwrap();
    for kind in ["employee", "group"] {
        let source = sessions::create_session(&db, None, None, None, None, None).unwrap();
        let message: UiMessage = serde_json::from_value(json!({
            "id": kind, "role": "assistant", "content": "Legacy reply", "senderEmployeeId": "staff",
            "createdAt": "2026-12-19T00:00:00Z"
        }))
        .unwrap();
        sessions::append_message(&db, &source.id, &message, None).unwrap();
        db.conn().execute(
            "UPDATE sessions SET session_kind=?1,employee_id=?2,group_config_json=?3 WHERE id=?4",
            rusqlite::params![kind, (kind=="employee").then_some("staff"), (kind=="group").then_some("{}"), source.id],
        ).unwrap();
        let err = sessions::begin_turn(&db, &source.id, None, None).unwrap_err();
        assert!(err.to_string().starts_with("PERMISSION_DENIED:"));
        let ForkSessionResult::Created(fork) =
            sessions::fork_session_through(&db, &source.id, None, None).unwrap()
        else {
            panic!("Expected a direct fork");
        };
        let reloaded = sessions::session_summary(&db, &fork.summary.id)
            .unwrap()
            .unwrap();
        for summary in [&fork.summary, &reloaded] {
            assert_eq!(summary.session_kind.as_deref(), Some("direct"));
            assert!(summary.employee_id.is_none());
            assert!(summary.group_config.is_none());
        }
        sessions::begin_turn(&db, &fork.summary.id, None, None).unwrap();
        let original = sessions::get_session(&db, &source.id).unwrap().unwrap();
        assert_eq!(original.summary.session_kind.as_deref(), Some(kind));
        assert_eq!(
            original.messages[0].sender_employee_id.as_deref(),
            Some("staff")
        );
        assert_eq!(original.messages[0].content, "Legacy reply");
    }
}
