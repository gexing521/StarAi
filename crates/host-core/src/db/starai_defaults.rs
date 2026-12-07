//! One-time product-default upgrades, separate from schema migrations.
use super::{anyhow, Database, Result};
use serde_json::json;

const NAMESPACE: &str = "staraiMigrations";
const AGENT_DEFAULT: &str = "agentDefaultV1";
const PENDING: &str = "staraiAgentSessionsPendingV1";
const LEGACY_GOAL_PENDING: &str = "staraiGoalSessionsPendingV1";

/// Run after startup recovery and before exposing settings. Snapshot existing
/// conversations once; later user choices and new conversations are not reset.
pub(crate) fn migrate(db: &Database) -> Result<()> {
    if db.kv_get(NAMESPACE, AGENT_DEFAULT)?.is_none() {
        let original = db.get_setting("app")?;
        let mut settings = original.clone().unwrap_or_else(|| json!({}));
        let object = settings.as_object_mut().ok_or_else(|| {
            anyhow!("app settings must be an object for the Agent default upgrade")
        })?;
        object.insert("defaultMode".into(), json!("agent"));
        let tx = db.conn().unchecked_transaction()?;
        // Supersede any deferred Goal-default conversion from an earlier release
        // so settled conversations never flip back to Goal.
        tx.execute("DELETE FROM kv WHERE ns = ?1", [LEGACY_GOAL_PENDING])?;
        let previous = tx
            .prepare(
                "SELECT id, mode, mode_snapshot_hash FROM sessions
                      WHERE mode != 'agent' AND deleted_at IS NULL",
            )?
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut sessions = serde_json::Map::new();
        for (id, mode, snapshot) in previous {
            let saved = json!({"mode": mode, "modeSnapshotHash": snapshot});
            db.kv_set(PENDING, &id, &saved)?;
            sessions.insert(id, saved);
        }
        // A fresh profile must keep settings absent so settings.get supplies
        // its complete default object (compaction, Enter-to-send, etc.).
        if original.is_some() {
            db.set_setting("app", &settings)?;
        }
        db.kv_set(
            NAMESPACE,
            AGENT_DEFAULT,
            &json!({
                "previousDefaultMode": original.as_ref().and_then(|value| value.get("defaultMode")),
                "previousSessions": sessions
            }),
        )?;
        tx.commit()?;
    }
    settle_pending(db)
}

/// Defer active turns, staged tasks and Plan approvals until they settle. The
/// pending entries survive restart; each mode update and removal is atomic.
pub(crate) fn settle_pending(db: &Database) -> Result<()> {
    let ids = db
        .conn()
        .prepare_cached("SELECT key FROM kv WHERE ns = ?1")?
        .query_map([PENDING], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in ids {
        let busy: bool = db.conn().query_row(
            "SELECT EXISTS(SELECT 1 FROM turns WHERE session_id=?1 AND status='running')
             OR EXISTS(SELECT 1 FROM mode_runs WHERE session_id=?1
                       AND state IN ('running','waiting','paused','budget_exhausted'))
             OR EXISTS(SELECT 1 FROM plan_approvals WHERE session_id=?1
                       AND (status='pending' OR execution_state IN ('queued','running')))",
            [&id],
            |row| row.get(0),
        )?;
        if busy {
            continue;
        }
        let tx = db.conn().unchecked_transaction()?;
        // Keep timestamps, ordering, model, permission and transcript unchanged.
        // The old definition remains stored for recovery, but cannot govern Agent.
        tx.execute(
            "UPDATE sessions SET mode='agent', mode_snapshot_hash=NULL
                    WHERE id=?1 AND deleted_at IS NULL",
            [&id],
        )?;
        db.kv_delete(PENDING, &id)?;
        tx.commit()?;
    }
    Ok(())
}

/// A failed deferred conversion must not turn successful task settlement into
/// an error. Its durable pending entry allows the next settlement/startup to retry.
pub(crate) fn retry_pending(db: &Database) {
    if let Err(error) = settle_pending(db) {
        tracing::warn!(%error, "deferred Agent mode upgrade will retry");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn upgrades_existing_defaults_and_sessions_once_preserving_other_settings() {
        for mode in ["goal", "plan", "chat", "agent"] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("pi.sqlite");
            let db = Database::open(&path).unwrap();
            let original = json!({"defaultMode": mode,"language":"zh-CN","defaultPermissionMode":"ask","theme":"dark"});
            db.set_setting("app", &original).unwrap();
            // Simulate a profile that previously ran goalDefaultV1 with a leftover pending entry.
            db.kv_set(NAMESPACE, "goalDefaultV1", &json!({"previousDefaultMode":"agent"}))
                .unwrap();
            let session =
                crate::sessions::create_session(&db, None, Some("goal".into()), None, None, None)
                    .unwrap();
            db.kv_set(LEGACY_GOAL_PENDING, &session.id, &json!({"mode":"agent"}))
                .unwrap();
            migrate(&db).unwrap();
            let settings = db.get_setting("app").unwrap().unwrap();
            assert_eq!(settings["defaultMode"], "agent");
            assert_eq!(settings["defaultPermissionMode"], "ask");
            assert_eq!(settings["language"], "zh-CN");
            assert_eq!(settings["theme"], "dark");
            assert_eq!(
                db.kv_get(NAMESPACE, AGENT_DEFAULT).unwrap().unwrap()["previousDefaultMode"],
                original["defaultMode"]
            );
            assert!(db.kv_get(LEGACY_GOAL_PENDING, &session.id).unwrap().is_none());
            assert_eq!(
                db.conn()
                    .query_row(
                        "SELECT mode FROM sessions WHERE id=?1",
                        [&session.id],
                        |r| r.get::<_, String>(0)
                    )
                    .unwrap(),
                "agent"
            );
            // Later explicit user choices survive restart.
            db.set_setting("app", &json!({"defaultMode":"goal"}))
                .unwrap();
            crate::sessions::configure_session(&db, &session.id, "goal", None, None).unwrap();
            drop(db);
            let reopened = Database::open(&path).unwrap();
            migrate(&reopened).unwrap();
            assert_eq!(
                crate::sessions::get_session(&reopened, &session.id)
                    .unwrap()
                    .unwrap()
                    .summary
                    .mode,
                "goal"
            );
            assert_eq!(
                reopened.get_setting("app").unwrap().unwrap()["defaultMode"],
                "goal"
            );
        }
    }
    #[test]
    fn missing_settings_and_failed_transaction_can_be_retried() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("pi.sqlite")).unwrap();
        db.conn().execute_batch("CREATE TRIGGER reject_default_marker BEFORE INSERT ON kv WHEN NEW.ns='staraiMigrations' BEGIN SELECT RAISE(ABORT,'blocked'); END;").unwrap();
        assert!(migrate(&db).is_err());
        assert!(db.get_setting("app").unwrap().is_none());
        assert!(db.kv_get(NAMESPACE, AGENT_DEFAULT).unwrap().is_none());
        db.conn()
            .execute_batch("DROP TRIGGER reject_default_marker;")
            .unwrap();
        migrate(&db).unwrap();
        assert!(db.get_setting("app").unwrap().is_none());
        assert!(db.kv_get(NAMESPACE, AGENT_DEFAULT).unwrap().is_some());
    }
    #[test]
    fn running_conversation_switches_only_after_its_turn_settles() {
        for outcome in ["completed", "aborted", "error"] {
            let dir = tempfile::tempdir().unwrap();
            let db = Database::open(&dir.path().join("pi.sqlite")).unwrap();
            let session =
                crate::sessions::create_session(&db, None, Some("goal".into()), None, None, None)
                    .unwrap();
            let turn = crate::sessions::begin_turn(&db, &session.id, None, None).unwrap();
            migrate(&db).unwrap();
            assert_eq!(
                crate::sessions::get_session(&db, &session.id)
                    .unwrap()
                    .unwrap()
                    .summary
                    .mode,
                "goal"
            );
            assert!(db.kv_get(PENDING, &session.id).unwrap().is_some());
            crate::sessions::end_turn(&db, &turn, outcome, None, None, false).unwrap();
            let upgraded = crate::sessions::get_session(&db, &session.id)
                .unwrap()
                .unwrap()
                .summary;
            assert_eq!(upgraded.mode, "agent");
            assert_eq!(upgraded.updated_at, session.updated_at);
            assert_eq!(upgraded.permission_mode, session.permission_mode);
            assert!(db.kv_get(PENDING, &session.id).unwrap().is_none());
        }
    }
    #[test]
    fn startup_retries_failed_session_conversion_without_losing_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pi.sqlite");
        let db = Database::open(&path).unwrap();
        db.set_setting("app", &json!({"defaultMode":"goal"}))
            .unwrap();
        let session = crate::sessions::create_session(
            &db,
            Some("Saved chat".into()),
            Some("goal".into()),
            None,
            None,
            None,
        )
        .unwrap();
        let message: crate::sessions::UiMessage = serde_json::from_value(json!({
            "id": "saved-user-message", "role": "user", "content": "Keep this history",
            "createdAt": "2026-12-06T00:00:00.000Z"
        }))
        .unwrap();
        crate::sessions::append_message(&db, &session.id, &message, None).unwrap();
        let before = crate::sessions::get_session(&db, &session.id)
            .unwrap()
            .unwrap()
            .summary;
        let transcript = crate::transcripts::transcript_path(dir.path(), &session.id).unwrap();
        let original_bytes = std::fs::read(&transcript).unwrap();
        db.conn().execute_batch("CREATE TRIGGER reject_agent_upgrade BEFORE UPDATE OF mode ON sessions WHEN NEW.mode='agent' BEGIN SELECT RAISE(ABORT,'blocked'); END;").unwrap();
        assert!(migrate(&db).is_err());
        assert!(db.kv_get(PENDING, &session.id).unwrap().is_some());
        assert_eq!(
            crate::sessions::get_session(&db, &session.id)
                .unwrap()
                .unwrap()
                .summary
                .mode,
            "goal"
        );
        db.conn()
            .execute_batch("DROP TRIGGER reject_agent_upgrade;")
            .unwrap();
        drop(db);
        let app = crate::state::AppState::open(dir.path()).unwrap();
        assert_eq!(
            app.db.get_setting("app").unwrap().unwrap()["defaultMode"],
            "agent"
        );
        let upgraded = crate::sessions::get_session(&app.db, &session.id)
            .unwrap()
            .unwrap()
            .summary;
        assert_eq!(upgraded.mode, "agent");
        assert_eq!(upgraded.title, "Saved chat");
        assert_eq!(upgraded.message_count, 1);
        assert_eq!(std::fs::read(transcript).unwrap(), original_bytes);
        assert_eq!(upgraded.updated_at, before.updated_at);
        assert!(app.db.kv_get(PENDING, &session.id).unwrap().is_none());
    }
}
