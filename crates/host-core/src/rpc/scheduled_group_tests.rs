use super::*;

#[test]
fn target_direct_session_runs_in_place_and_stays_visible_in_sidebar() {
    let dir = tempfile::tempdir().unwrap();
    let mut st = AppState::open(dir.path()).unwrap();
    st.handshook = true;

    let direct = sessions::create_session(
        &st.db,
        Some("Release War Room".into()),
        Some("agent".into()),
        None,
        None,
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
            "targetSessionId": direct.id,
            "maxConsecutiveFailures": 3
        }),
    )
    .unwrap()["task"]
        .clone();
    let task_id = created["id"].as_str().unwrap();
    assert_eq!(created["targetSessionId"], json!(direct.id));
    assert_eq!(created["maxConsecutiveFailures"], json!(3));

    let count_before = sessions::list_sessions(&st.db).unwrap().len();
    let launch = handle(&st, "scheduled.run", json!({ "id": task_id })).unwrap();
    assert_eq!(launch["sessionId"], json!(direct.id));
    assert_eq!(launch["sessionKind"], json!("direct"));
    assert_eq!(
        sessions::list_sessions(&st.db).unwrap().len(),
        count_before,
        "targeting an existing direct session must not spawn a new session"
    );

    let summary = sessions::list_sessions(&st.db)
        .unwrap()
        .into_iter()
        .find(|s| s.id == direct.id)
        .expect("direct session stays listed");
    assert!(
        !summary.scheduled_run,
        "targeted direct sessions must not be hidden as automation-only runs"
    );
    let detail = sessions::get_session(&st.db, &direct.id).unwrap().unwrap();
    assert!(!detail.summary.scheduled_run);
    let page = crate::session_search::search(&st.db, "Release War Room", 0, 10).unwrap();
    let hit = page
        .hits
        .iter()
        .find(|hit| hit.session.id == direct.id)
        .unwrap();
    assert!(
        !hit.session.scheduled_run,
        "search must not hide the target chat"
    );

    handle(
        &st,
        "scheduled.finishRun",
        json!({ "runId": launch["runId"], "status": "completed" }),
    )
    .unwrap();

    // Missing target session fails explicitly without creating a stray session.
    sessions::delete_session(&st.db, &direct.id).unwrap();
    let paused = scheduled::get_task(&st.db, task_id).unwrap().unwrap();
    assert!(!paused.enabled);
    assert_eq!(paused.auto_paused_reason.as_deref(), Some("target_missing"));
    assert_eq!(
        paused.target_session_id.as_deref(),
        Some(direct.id.as_str())
    );
    let history = scheduled::list_runs(&st.db, Some(task_id), 10).unwrap();
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].status, "completed");
    let enable = json!({ "id": task_id, "enabled": true });
    assert!(handle(&st, "scheduled.update", enable.clone()).is_err());
    let missing_err = handle(&st, "scheduled.run", json!({ "id": task_id })).unwrap_err();
    assert_eq!(
        missing_err.data.unwrap()["errorCode"],
        json!("SCHEDULE_TARGET_SESSION_NOT_FOUND")
    );
    let next = sessions::create_session(&st.db, None, None, None, None, None).unwrap();
    let rebind = json!({ "id": task_id, "targetSessionId": next.id });
    let updated = handle(&st, "scheduled.update", rebind).unwrap();
    assert_eq!(updated["task"]["enabled"], false);
    assert!(updated["task"].get("autoPausedReason").is_none());
    let resumed = handle(&st, "scheduled.update", enable).unwrap();
    assert_eq!(resumed["task"]["enabled"], true);
    let rebound = handle(&st, "scheduled.run", json!({"id":task_id})).unwrap();
    assert_eq!(rebound["sessionId"], next.id);
    assert_eq!(rebound["sessionKind"], "direct");
}

#[test]
fn reuse_after_unbinding_does_not_send_a_direct_prompt_into_the_former_group() {
    let dir = tempfile::tempdir().unwrap();
    let st = AppState::open(dir.path()).unwrap();
    let group = sessions::create_session(&st.db, None, None, None, None, None).unwrap();
    let task = handle(
        &st,
        "scheduled.create",
        json!({ "title": "Report", "prompt": "Report", "sessionMode": "reuse",
                "targetSessionId": group.id }),
    )
    .unwrap();
    let id = &task["task"]["id"];
    let run = handle(&st, "scheduled.run", json!({ "id": id })).unwrap();
    assert_eq!(run["sessionKind"], "direct");
    handle(
        &st,
        "scheduled.finishRun",
        json!({ "runId": run["runId"], "status": "completed" }),
    )
    .unwrap();
    // Simulate an older version converting the bound session to a group.
    st.db
        .conn()
        .execute(
            "UPDATE sessions SET session_kind='group' WHERE id=?1",
            [&group.id],
        )
        .unwrap();
    scheduled::automation::recover(&st.db).unwrap();
    let paused = scheduled::get_task(&st.db, id.as_str().unwrap())
        .unwrap()
        .unwrap();
    assert!(!paused.enabled);
    assert_eq!(paused.auto_paused_reason.as_deref(), Some("target_missing"));
    assert!(handle(&st, "scheduled.run", json!({ "id": id })).is_err());
    assert!(handle(
        &st,
        "scheduled.create",
        json!({ "prompt":"New", "targetSessionId":group.id })
    )
    .is_err());
    assert_eq!(sessions::list_sessions(&st.db).unwrap().len(), 1);
    handle(
        &st,
        "scheduled.update",
        json!({ "id": id, "targetSessionId": null }),
    )
    .unwrap();
    let next = handle(&st, "scheduled.run", json!({ "id": id })).unwrap();
    assert_eq!(next["sessionKind"], "direct");
    assert_ne!(next["sessionId"], group.id);
    assert_eq!(
        scheduled::list_runs(&st.db, id.as_str(), 10).unwrap().len(),
        2
    );
}

#[test]
fn orphaned_target_is_paused_on_restart_and_on_manual_run() {
    let dir = tempfile::tempdir().unwrap();
    let st = AppState::open(dir.path()).unwrap();
    let group = sessions::create_session(&st.db, None, None, None, None, None).unwrap();
    let input = json!({ "targetSessionId": group.id, "prompt": "Daily check" });
    let task = scheduled::create_task(&st.db, &input).unwrap();
    let request = json!({ "id": task.id });
    let run = handle(&st, "scheduled.run", request.clone()).unwrap();
    // Simulate deletion by a previous desktop version.
    st.db
        .conn()
        .execute(
            "UPDATE sessions SET deleted_at = 1 WHERE id = ?1",
            [&group.id],
        )
        .unwrap();
    scheduled::automation::recover(&st.db).unwrap();
    let done = json!({ "runId": run["runId"], "status": "completed" });
    handle(&st, "scheduled.finishRun", done).unwrap();
    let read = || scheduled::get_task(&st.db, &task.id).unwrap().unwrap();
    assert!(!read().enabled);
    assert_eq!(read().auto_paused_reason.as_deref(), Some("target_missing"));
    st.db
        .conn()
        .execute("UPDATE scheduled_tasks SET enabled = 1", [])
        .unwrap();
    assert!(handle(&st, "scheduled.run", request).is_err());
    assert!(!read().enabled);
    assert!(scheduled::create_task(&st.db, &input).is_err());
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
