use super::*;

fn definition(mode: &str) -> Value {
    json!({ "version": 1, "id": mode, "permission": "contract", "stages": [] })
}

#[tokio::test]
async fn session_create_persists_mode_snapshot_and_policy() {
    let dir = tempfile::tempdir().unwrap();
    let mut app = AppState::open(dir.path()).unwrap();
    app.handshook = true;
    let state = Arc::new(Mutex::new(app));
    let (tx, _rx) = mpsc::unbounded_channel();
    for mode in ["goal", "review"] {
        let result = handle_request(
            state.clone(),
            "session.create",
            json!({
                "mode": mode, "modeSnapshot": definition(mode)
            }),
            tx.clone(),
        )
        .await
        .unwrap();
        let app = state.lock().await;
        let id = result["session"]["id"].as_str().unwrap();
        let hash: Option<String> = app
            .db
            .conn()
            .query_row(
                "SELECT mode_snapshot_hash FROM sessions WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .unwrap();
        assert!(hash.is_some(), "{mode} must have its snapshot at creation");
        assert_eq!(
            crate::mode_runs::tool_policy(&app.db, id).unwrap(),
            Some(crate::mode_runs::ToolPolicy::Contract)
        );
    }
}

#[tokio::test]
async fn session_create_rejects_invalid_snapshot_without_leaving_a_session() {
    let dir = tempfile::tempdir().unwrap();
    let mut app = AppState::open(dir.path()).unwrap();
    app.handshook = true;
    let state = Arc::new(Mutex::new(app));
    let (tx, _rx) = mpsc::unbounded_channel();
    let error = handle_request(
        state.clone(),
        "session.create",
        json!({
            "mode": "review", "modeSnapshot": definition("other")
        }),
        tx,
    )
    .await
    .unwrap_err();
    assert_eq!(error.data.unwrap()["errorCode"], "MODE_SNAPSHOT_INVALID");
    assert!(sessions::list_sessions(&state.lock().await.db)
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn session_create_rolls_back_snapshot_when_session_insert_fails() {
    let dir = tempfile::tempdir().unwrap();
    let mut app = AppState::open(dir.path()).unwrap();
    app.handshook = true;
    app.db
        .conn()
        .execute_batch(
            "CREATE TRIGGER reject_session BEFORE INSERT ON sessions
         BEGIN SELECT RAISE(ABORT, 'synthetic insert failure'); END;",
        )
        .unwrap();
    let state = Arc::new(Mutex::new(app));
    let (tx, _rx) = mpsc::unbounded_channel();
    assert!(handle_request(
        state.clone(),
        "session.create",
        json!({
            "mode": "review", "modeSnapshot": definition("review")
        }),
        tx
    )
    .await
    .is_err());
    let app = state.lock().await;
    assert!(sessions::list_sessions(&app.db).unwrap().is_empty());
    let count: i64 = app
        .db
        .conn()
        .query_row("SELECT count(*) FROM mode_snapshots", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 0);
}

#[tokio::test]
async fn canvas_session_ownership_survives_reads_and_never_enters_search() {
    let dir = tempfile::tempdir().unwrap();
    let mut app = AppState::open(dir.path()).unwrap();
    app.handshook = true;
    let state = Arc::new(Mutex::new(app));
    let (tx, _rx) = mpsc::unbounded_channel();
    let call = |params| handle_request(state.clone(), "session.create", params, tx.clone());
    for invalid in [
        json!({"canvasId": ""}),
        json!({"canvasId": "a/b"}),
        json!({"canvasId": 1}),
        json!({"canvasId": "a", "mode": "plan"}),
        json!({"canvasId": "a", "projectPath": "/ordinary"}),
        json!({"canvasId": "a", "sessionKind": "employee"}),
    ] {
        assert!(call(invalid).await.is_err());
    }
    let ordinary = call(json!({"title": "Storyboard"})).await.unwrap();
    assert!(ordinary["session"].get("canvasId").is_none());
    let board = call(json!({"title": "Storyboard", "canvasId": "board_1"}))
        .await
        .unwrap();
    assert_eq!(board["session"]["canvasId"], "board_1");
    let id = board["session"]["id"].as_str().unwrap();
    drop(state);
    let reopened = AppState::open(dir.path()).unwrap();
    let db = &reopened.db;
    let rows = sessions::list_sessions(db).unwrap();
    assert_eq!(rows.len(), 2);
    let row = rows.iter().find(|row| row.id == id).unwrap();
    assert_eq!(serde_json::to_value(row).unwrap()["canvasId"], "board_1");
    let detail = sessions::get_session(db, id).unwrap().unwrap();
    assert_eq!(serde_json::to_value(detail).unwrap()["canvasId"], "board_1");
    let hits = crate::session_search::search(db, "Storyboard", 0, 20).unwrap();
    assert_eq!(hits.hits.len(), 1);
    assert_ne!(hits.hits[0].session.id, id);
    let sessions::ForkSessionResult::Created(child) =
        sessions::fork_session_through(db, id, None, None).unwrap()
    else {
        panic!("Expected a canvas fork");
    };
    assert_eq!(child.summary.canvas_id.as_deref(), Some("board_1"));
    assert_eq!(
        sessions::session_summary(db, &child.summary.id)
            .unwrap()
            .unwrap()
            .canvas_id,
        child.summary.canvas_id
    );
    assert!(sessions::configure_session(db, id, "plan", None, None).is_err());
    assert!(sessions::move_session_project(db, id, None).is_err());
    assert!(sessions::delete_session(db, id).unwrap());
    assert!(db.kv_get("canvas.session.v1", id).unwrap().is_none());
}

#[tokio::test]
async fn retired_employee_routes_cannot_create_or_upgrade_a_session() {
    let dir = tempfile::tempdir().unwrap();
    let mut app = AppState::open(dir.path()).unwrap();
    app.handshook = true;
    let state = Arc::new(Mutex::new(app));
    let (tx, _rx) = mpsc::unbounded_channel();
    let call = |method, params| handle_request(state.clone(), method, params, tx.clone());
    for invalid in [
        json!({"sessionKind": "employee", "employeeId": "staff"}),
        json!({"sessionKind": "group"}),
        json!({"sessionKind": "direct", "groupConfig": {}}),
        json!({"employeeId": "staff"}),
    ] {
        let error = call("session.create", invalid).await.unwrap_err();
        assert_eq!(error.data.unwrap()["errorCode"], "INVALID_PARAMS");
    }
    assert!(sessions::list_sessions(&state.lock().await.db)
        .unwrap()
        .is_empty());
    let created = call("session.create", json!({"sessionKind":"direct"}))
        .await
        .unwrap();
    let id = &created["session"]["id"];
    for method in [
        "session.replaceAssistantMessage",
        "session.updateGroupConfig",
        "groupRuns.list",
        "groupRuns.get",
        "groupRuns.upsert",
        "groupRuns.delete",
        "search.group",
        "employee.knowledgeIndex",
        "employee.knowledgeSearch",
        "employee.knowledgeRead",
    ] {
        let error = call(method, json!({"sessionId":id, "groupConfig": {}}))
            .await
            .unwrap_err();
        assert_eq!(error.code, -32601, "{method}");
    }
    assert!(call("session.beginTurn", json!({"sessionId":id}))
        .await
        .is_ok());
}

#[tokio::test]
async fn retired_history_is_readable_but_cannot_be_rewritten_or_extended() {
    let dir = tempfile::tempdir().unwrap();
    let mut app = AppState::open(dir.path()).unwrap();
    app.handshook = true;
    let state = Arc::new(Mutex::new(app));
    let (tx, _rx) = mpsc::unbounded_channel();
    let call = |method, params| handle_request(state.clone(), method, params, tx.clone());
    for kind in ["employee", "group"] {
        let created = call("session.create", json!({})).await.unwrap();
        let id = created["session"]["id"].as_str().unwrap();
        let message = |key: &str| {
            json!({"sessionId":id, "message":{"id":key, "role":"user", "content":"Saved",
                "createdAt":"2025-01-01T00:00:00Z", "status":"complete"}})
        };
        call("session.appendMessage", message(kind)).await.unwrap();
        state
            .lock()
            .await
            .db
            .conn()
            .execute(
                "UPDATE sessions SET session_kind=?1 WHERE id=?2",
                rusqlite::params![kind, id],
            )
            .unwrap();
        for (method, params) in [
            ("session.appendMessage", message("new")),
            (
                "session.replaceMessages",
                json!({"sessionId":id,"messages":[]}),
            ),
            (
                "session.truncateFrom",
                json!({"sessionId":id,"truncateBefore":0}),
            ),
            (
                "session.deleteMessage",
                json!({"sessionId":id,"messageId":kind}),
            ),
        ] {
            let error = call(method, params).await.unwrap_err();
            assert!(
                error.message.contains("retired chat"),
                "{method}: {error:?}"
            );
        }
        let session = sessions::get_session(&state.lock().await.db, id)
            .unwrap()
            .unwrap();
        assert_eq!(session.messages.len(), 1);
        assert_eq!(session.messages[0].content, "Saved");
    }
}
