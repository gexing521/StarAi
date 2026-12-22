use super::*;

#[test]
fn target_group_session_runs_in_place_and_stays_visible_in_sidebar() {
    let dir = tempfile::tempdir().unwrap();
    let mut st = AppState::open(dir.path()).unwrap();
    st.handshook = true;

    let group = sessions::create_session(
        &st.db,
        Some("Release War Room".into()),
        Some("agent".into()),
        None,
        None,
        None,
    )
    .unwrap();
    sessions::update_session_group_config(
        &st.db,
        &group.id,
        &json!({ "mode": "discuss", "memberIds": ["pm", "eng"], "leaderId": "pm" }),
        None,
    )
    .unwrap();

    let created = handle(
        &st,
        "scheduled.create",
        json!({
            "title": "Daily standup",
            "prompt": "Summarize yesterday's blockers",
            "cadence": "daily",
            "schedule": { "hour": 9, "minute": 30, "weekday": 0 },
            "targetSessionId": group.id,
            "maxConsecutiveFailures": 3
        }),
    )
    .unwrap()["task"]
        .clone();
    let task_id = created["id"].as_str().unwrap();
    assert_eq!(created["targetSessionId"], json!(group.id));
    assert_eq!(created["maxConsecutiveFailures"], json!(3));

    let count_before = sessions::list_sessions(&st.db).unwrap().len();
    let launch = handle(&st, "scheduled.run", json!({ "id": task_id })).unwrap();
    assert_eq!(launch["sessionId"], json!(group.id));
    assert_eq!(launch["sessionKind"], json!("group"));
    assert_eq!(
        sessions::list_sessions(&st.db).unwrap().len(),
        count_before,
        "targeting an existing group session must not spawn a new session"
    );

    let summary = sessions::list_sessions(&st.db)
        .unwrap()
        .into_iter()
        .find(|s| s.id == group.id)
        .expect("group session stays listed");
    assert!(
        !summary.scheduled_run,
        "targeted group sessions must not be hidden as automation-only runs"
    );
    let detail = sessions::get_session(&st.db, &group.id).unwrap().unwrap();
    assert!(!detail.summary.scheduled_run);

    handle(
        &st,
        "scheduled.finishRun",
        json!({ "runId": launch["runId"], "status": "completed" }),
    )
    .unwrap();

    // Missing target session fails explicitly without creating a stray session.
    sessions::delete_session(&st.db, &group.id).unwrap();
    let missing_err = handle(&st, "scheduled.run", json!({ "id": task_id })).unwrap_err();
    assert_eq!(
        missing_err.data.unwrap()["errorCode"],
        json!("SCHEDULE_TARGET_SESSION_NOT_FOUND")
    );
}

#[test]
fn consecutive_failures_auto_pause_and_reset_on_success_or_reenable() {
    let dir = tempfile::tempdir().unwrap();
    let mut st = AppState::open(dir.path()).unwrap();
    st.handshook = true;

    let created = handle(
        &st,
        "scheduled.create",
        json!({
            "title": "Health check",
            "prompt": "Check services",
            "cadence": "manual",
            "schedule": null,
            "maxConsecutiveFailures": 2
        }),
    )
    .unwrap()["task"]
        .clone();
    let task_id = created["id"].as_str().unwrap().to_string();

    // Failure #1 increments counter without pausing yet.
    let r1 = handle(&st, "scheduled.run", json!({ "id": task_id })).unwrap();
    handle(
        &st,
        "scheduled.finishRun",
        json!({ "runId": r1["runId"], "status": "error", "errorCode": "GROUP_RUN_FAILED" }),
    )
    .unwrap();
    let after1 = scheduled::get_task(&st.db, &task_id).unwrap().unwrap();
    assert_eq!(after1.consecutive_failures, 1);
    assert!(after1.enabled);
    assert_eq!(after1.auto_paused_reason, None);

    // Failure #2 trips the circuit breaker and auto-pauses the task.
    let r2 = handle(&st, "scheduled.run", json!({ "id": task_id })).unwrap();
    handle(
        &st,
        "scheduled.finishRun",
        json!({ "runId": r2["runId"], "status": "error", "errorCode": "GROUP_RUN_FAILED" }),
    )
    .unwrap();
    let after2 = scheduled::get_task(&st.db, &task_id).unwrap().unwrap();
    assert_eq!(after2.consecutive_failures, 2);
    assert!(!after2.enabled);
    assert_eq!(
        after2.auto_paused_reason.as_deref(),
        Some("consecutive_failures")
    );

    // Re-enabling explicitly clears failure count and auto-paused reason.
    let reenabled = handle(
        &st,
        "scheduled.update",
        json!({ "id": task_id, "enabled": true }),
    )
    .unwrap()["task"]
        .clone();
    assert_eq!(reenabled["enabled"], json!(true));
    assert_eq!(reenabled["consecutiveFailures"], json!(0));
    assert!(reenabled.get("autoPausedReason").is_none());

    // Failure #1 followed by a completed run resets the failure counter to 0.
    let r3 = handle(&st, "scheduled.run", json!({ "id": task_id })).unwrap();
    handle(
        &st,
        "scheduled.finishRun",
        json!({ "runId": r3["runId"], "status": "error" }),
    )
    .unwrap();
    assert_eq!(
        scheduled::get_task(&st.db, &task_id)
            .unwrap()
            .unwrap()
            .consecutive_failures,
        1
    );
    let r4 = handle(&st, "scheduled.run", json!({ "id": task_id })).unwrap();
    handle(
        &st,
        "scheduled.finishRun",
        json!({ "runId": r4["runId"], "status": "completed" }),
    )
    .unwrap();
    let after4 = scheduled::get_task(&st.db, &task_id).unwrap().unwrap();
    assert_eq!(after4.consecutive_failures, 0);
    assert!(after4.enabled);
}
