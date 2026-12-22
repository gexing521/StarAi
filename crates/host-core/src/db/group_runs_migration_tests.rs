use super::{Database, SCHEMA_VERSION};
use rusqlite::Connection;
use serde_json::json;

#[test]
fn v35_database_migrates_to_v36_and_supports_fencing_and_recovery() {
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

        let state_v1 = json!({ "sessionId": "g1", "running": true, "activeSpeakerIds": ["a"], "queuedSpeakerIds": [], "round": 1, "maxRounds": 2 });
        let resume_v1 = json!({ "requestId": "u1", "configKey": "k1", "round": 2, "spokenInRound": [], "alreadySpokenIds": ["a"], "handoffIds": ["b"], "intended": ["a", "b"], "state": state_v1 });
        assert!(db
            .group_run_upsert(
                "g1",
                "run-1",
                1,
                "running",
                Some("u1"),
                "k1",
                &state_v1,
                Some(&resume_v1),
                None,
                Some(&json!({ "paid": ["GenerateImages"], "commands": [], "receipts": [], "unsafeToRepeat": ["1:a"] })),
                true,
            )
            .unwrap());

        // Stale sequence or wrong run_id without allow_replace must be rejected.
        assert!(!db
            .group_run_upsert(
                "g1",
                "run-1",
                0,
                "completed",
                Some("u1"),
                "k1",
                &state_v1,
                None,
                None,
                None,
                false,
            )
            .unwrap());
        assert!(!db
            .group_run_upsert(
                "g1",
                "run-old",
                99,
                "completed",
                Some("u0"),
                "k1",
                &state_v1,
                None,
                None,
                None,
                false,
            )
            .unwrap());
        // New run with allow_replace wins.
        let state_v2 = json!({ "sessionId": "g1", "running": true, "activeSpeakerIds": ["b"], "queuedSpeakerIds": [], "round": 1, "maxRounds": 2 });
        assert!(db
            .group_run_upsert(
                "g1",
                "run-2",
                1,
                "running",
                Some("u2"),
                "k1",
                &state_v2,
                Some(&resume_v1),
                None,
                None,
                true,
            )
            .unwrap());
    }

    // Reopening recovers any leftover `running` row as `paused` + `interrupted` + `resumable`.
    {
        let db = Database::open(&db_path).unwrap();
        let row = db.group_run_get("g1").unwrap().expect("recovered row");
        assert_eq!(row["runId"], "run-2");
        assert_eq!(row["status"], "paused");
        assert_eq!(row["state"]["running"], false);
        assert_eq!(row["state"]["notice"], "interrupted");
        assert_eq!(row["state"]["resumable"], true);
        assert_eq!(db.group_run_list_active_or_resumable().unwrap().len(), 1);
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
fn upgrade_to_group_clears_employee_id_and_fork_persists_session_identity() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("upgrade-fork.db");
    let db = Database::open(&db_path).unwrap();

    let created = crate::sessions::create_session(
        &db,
        Some("Solo chat".to_string()),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    let emp_summary = crate::sessions::set_session_identity(
        &db,
        &created.id,
        "employee",
        Some("emp-pm"),
        None,
    )
    .unwrap()
    .expect("employee session");
    assert_eq!(emp_summary.session_kind.as_deref(), Some("employee"));
    assert_eq!(emp_summary.employee_id.as_deref(), Some("emp-pm"));

    // Upgrading an employee session to group clears employee_id and sets group_config_json.
    let group_cfg = json!({ "memberIds": ["emp-pm", "emp-eng"], "mode": "handoff" });
    let upgraded = crate::sessions::update_session_group_config(
        &db,
        &created.id,
        &group_cfg,
        Some("Upgraded Team"),
    )
    .unwrap()
    .expect("upgraded session");
    assert_eq!(upgraded.session_kind.as_deref(), Some("group"));
    assert_eq!(upgraded.employee_id, None);
    assert_eq!(upgraded.title, "Upgraded Team");
    assert_eq!(upgraded.group_config, Some(group_cfg.clone()));

    // Forking a group session persists session_kind and group_config_json in SQLite.
    let forked = match crate::sessions::fork_session_through(&db, &created.id, Some("Forked Team"), None).unwrap() {
        crate::sessions::ForkSessionResult::Created(detail) => detail,
        _ => panic!("expected Created fork"),
    };
    let reloaded = crate::sessions::session_summary(&db, &forked.summary.id)
        .unwrap()
        .expect("reloaded forked session");
    assert_eq!(reloaded.session_kind.as_deref(), Some("group"));
    assert_eq!(reloaded.employee_id, None);
    assert_eq!(reloaded.group_config, Some(group_cfg));
}

#[test]
fn running_turn_blocks_upgrade_until_settlement() {
    use crate::sessions::*;
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("busy.db")).unwrap();
    let chat = create_session(&db, None, None, None, None, None).unwrap();
    let turn = begin_turn(&db, &chat.id, None, None).unwrap();
    let config = json!({"memberIds":["pm", "eng"], "mode":"discuss"});
    let err = update_session_group_config(&db, &chat.id, &config, None).unwrap_err();
    assert_eq!(err.to_string(), "AGENT_BUSY");
    let unchanged = session_summary(&db, &chat.id).unwrap().unwrap();
    assert_eq!(unchanged.session_kind.as_deref(), Some("direct"));
    end_turn(&db, &turn, "aborted", None, None, false).unwrap();
    assert!(update_session_group_config(&db, &chat.id, &config, None).is_ok());
}
