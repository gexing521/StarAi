//! `computer.*` RPC: the only way into the computer-use capability.
//!
//! Every method re-reads the live grant and the denylist from settings rather
//! than trusting anything in the request. The request may name a `grantId` and
//! a `sessionId`, and both are checked against the grant the host minted — a
//! caller cannot describe itself into authority it was not given.

use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde_json::{json, Value};
use tokio::sync::Mutex;

use crate::audit;
use crate::computer::{self, backend, policy, Action, CaptureMode, InputPolicy, Refusal};
use crate::state::AppState;

use super::{rpc_err, JsonRpcError};

fn refusal_err(refusal: Refusal) -> JsonRpcError {
    // 1006 is the host's "tool denied by policy" family; the public code is
    // what the caller branches on, and the message carries no window content.
    rpc_err(1006, refusal.message(), refusal.code())
}

fn invalid(message: &str) -> JsonRpcError {
    rpc_err(1002, message.to_string(), "INVALID_PARAMS")
}

/// Computer use is allowed in builtin Agent mode and in a builtin Goal
/// session whose active tool policy is Agent (its `work` stage). Plan,
/// legacy read-only Goal, and custom contract modes remain refused.
fn require_agent_session(state: &AppState, session_id: &str) -> Result<(), JsonRpcError> {
    let auth = crate::mode_runs::authorization(&state.db, session_id)
        .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?;
    let allowed = auth.as_ref().is_some_and(|auth| {
        auth.policy == crate::mode_runs::ToolPolicy::Agent
            && matches!(auth.mode.as_str(), "agent" | "goal")
    });
    if !allowed {
        return Err(rpc_err(
            1006,
            "computer use requires Agent or Goal mode",
            "TOOL_DISABLED_IN_PLAN",
        ));
    }
    Ok(())
}

fn string_param(params: &Value, key: &str) -> Option<String> {
    params
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

/// Settings are the user's; the built-in credential denylist is not, so it is
/// added inside `Denylist` and cannot be removed by a settings write.
async fn denylist_from_settings(state: &Arc<Mutex<AppState>>) -> policy::Denylist {
    let st = state.lock().await;
    let stored = st.db.get_setting("app").ok().flatten();
    let entries = stored
        .as_ref()
        .and_then(|value| value.get("computerUse"))
        .and_then(|value| value.get("denylist"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    policy::Denylist::new(&entries)
}

async fn settings_enabled(state: &Arc<Mutex<AppState>>) -> bool {
    let st = state.lock().await;
    st.db
        .get_setting("app")
        .ok()
        .flatten()
        .as_ref()
        .and_then(|value| value.get("computerUse"))
        .and_then(|value| value.get("enabled"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

fn audit_computer(state: &AppState, kind: &str, session_id: Option<&str>, payload: Value) {
    if let Err(error) = audit::append(&state.db, kind, session_id, payload) {
        tracing::warn!(%error, "computer-use audit append failed");
    }
}

pub(crate) async fn handle(
    state: Arc<Mutex<AppState>>,
    method: &str,
    params: Value,
) -> Result<Value, JsonRpcError> {
    let desktop = backend::active();
    match method {
        // Capabilities are readable while the feature is off: the settings page
        // has to be able to say "unsupported here" before anything is enabled.
        "computer.capabilities" => Ok(serde_json::to_value(desktop.capabilities())
            .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?),

        // The settings row asks the OS on the user's click. It stays readable
        // while the feature is off: the grant is what makes computer use usable
        // at all, and asking for it must not require turning the feature on
        // first — that would make the toggle look broken on a fresh install.
        "computer.requestPermission" => {
            let accessibility = desktop
                .request_permission()
                .map_err(|error| refusal_err(error.into()))?;
            let st = state.lock().await;
            audit_computer(
                &st,
                "computer.permission.requested",
                None,
                json!({ "accessibility": accessibility }),
            );
            let mut capabilities = desktop.capabilities();
            capabilities.accessibility = accessibility;
            Ok(serde_json::to_value(capabilities)
                .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?)
        }

        "computer.listTargets" => {
            if !settings_enabled(&state).await {
                return Err(refusal_err(Refusal::Disabled));
            }
            let denylist = denylist_from_settings(&state).await;
            let targets = policy::list_targets(desktop.as_ref(), &denylist).map_err(refusal_err)?;
            Ok(json!({ "targets": targets }))
        }

        "computer.listApps" => {
            if !settings_enabled(&state).await {
                return Err(refusal_err(Refusal::Disabled));
            }
            let denylist = denylist_from_settings(&state).await;
            let apps = tokio::task::spawn_blocking(move || {
                let desktop = backend::active();
                policy::list_apps(desktop.as_ref(), &denylist)
            })
            .await
            .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?
            .map_err(refusal_err)?;
            Ok(json!({ "apps": apps }))
        }

        "computer.openApp" => {
            if !settings_enabled(&state).await {
                return Err(refusal_err(Refusal::Disabled));
            }
            let session_id = string_param(&params, "sessionId")
                .ok_or_else(|| invalid("sessionId is required"))?;
            let app = string_param(&params, "app")
                .ok_or_else(|| invalid("app is required"))?;
            let denylist = denylist_from_settings(&state).await;
            let now = Instant::now();
            {
                let st = state.lock().await;
                require_agent_session(&st, &session_id)?;
                policy::agent_mint_allowed(st.computer_stopped_at, now).map_err(refusal_err)?;
            }
            let app_query = app.clone();
            let opened = tokio::task::spawn_blocking(move || {
                let desktop = backend::active();
                policy::open_app(desktop.as_ref(), &denylist, &app_query)
            })
            .await
            .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?
            .map_err(refusal_err)?;
            let st = state.lock().await;
            audit_computer(
                &st,
                "computer.openApp",
                Some(&session_id),
                json!({
                    "app": opened.app_name,
                    "launched": opened.launched,
                    "alreadyRunning": opened.already_running,
                    "pending": opened.pending,
                }),
            );
            Ok(serde_json::to_value(opened)
                .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?)
        }

        "computer.openUrl" => {
            if !settings_enabled(&state).await {
                return Err(refusal_err(Refusal::Disabled));
            }
            let session_id = string_param(&params, "sessionId")
                .ok_or_else(|| invalid("sessionId is required"))?;
            let url = string_param(&params, "url")
                .ok_or_else(|| invalid("url is required"))?;
            let denylist = denylist_from_settings(&state).await;
            let now = Instant::now();
            {
                let st = state.lock().await;
                require_agent_session(&st, &session_id)?;
                policy::agent_mint_allowed(st.computer_stopped_at, now).map_err(refusal_err)?;
            }
            let url_arg = url.clone();
            let opened = tokio::task::spawn_blocking(move || {
                let desktop = backend::active();
                policy::open_url(desktop.as_ref(), &denylist, &url_arg)
            })
            .await
            .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?
            .map_err(refusal_err)?;
            let st = state.lock().await;
            audit_computer(
                &st,
                "computer.openUrl",
                Some(&session_id),
                json!({
                    "launched": opened.launched,
                    "app": opened.app_name,
                    "pending": opened.pending,
                }),
            );
            Ok(serde_json::to_value(opened)
                .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?)
        }

        "computer.grantCreate" => {
            if !settings_enabled(&state).await {
                return Err(refusal_err(Refusal::Disabled));
            }
            // No `targetId` is the normal case since ADR 0344: the grant covers
            // the desktop. An id still pins one window, which keeps the narrower
            // decision expressible for a caller that has one.
            let target_id = string_param(&params, "targetId");
            let session_id = string_param(&params, "sessionId")
                .ok_or_else(|| invalid("sessionId is required"))?;
            // `agent` is a mint the user did not click, so the Stop cooldown
            // applies to it; `user` is a direct desktop-UI decision.
            let agent_origin = match params.get("origin").and_then(Value::as_str) {
                Some("agent") => true,
                Some("user") | None => false,
                Some(_) => return Err(invalid("origin is invalid")),
            };
            let input_policy = match params.get("inputPolicy").and_then(Value::as_str) {
                Some("autonomous-in-scope") | None => InputPolicy::AutonomousInScope,
                Some("confirm-each") => InputPolicy::ConfirmEach,
                Some(_) => return Err(invalid("inputPolicy is invalid")),
            };
            let capture = match params.get("capture").and_then(Value::as_str) {
                Some("a11y-and-pixels") | None => CaptureMode::A11yAndPixels,
                Some("a11y-only") => CaptureMode::A11yOnly,
                Some(_) => return Err(invalid("capture is invalid")),
            };
            let action_budget = match params.get("actionBudget") {
                None | Some(Value::Null) => None,
                Some(value) => {
                    let Some(budget) = value.as_u64() else {
                        return Err(invalid("actionBudget is invalid"));
                    };
                    if budget < 1 || budget > u32::MAX as u64 {
                        return Err(invalid("actionBudget is invalid"));
                    }
                    Some(budget as u32)
                }
            };
            let idle_expiry = params
                .get("idleExpiryMs")
                .and_then(Value::as_u64)
                .map(Duration::from_millis)
                .unwrap_or(computer::DEFAULT_IDLE_EXPIRY);
            let denylist = denylist_from_settings(&state).await;
            let now = Instant::now();

            let mut st = state.lock().await;
            if agent_origin {
                require_agent_session(&st, &session_id)?;
                if let Err(refusal) = policy::agent_mint_allowed(st.computer_stopped_at, now) {
                    audit_computer(
                        &st,
                        "computer.grant.refused",
                        Some(&session_id),
                        json!({ "code": refusal.code() }),
                    );
                    return Err(refusal_err(refusal));
                }
                st.computer_stopped_at = None;
            }
            let grant = policy::create_grant(
                desktop.as_ref(),
                st.computer_grant.as_ref(),
                &denylist,
                policy::GrantRequest {
                    target_id,
                    session_id: session_id.clone(),
                    input_policy,
                    capture,
                    action_budget,
                    idle_expiry,
                },
                now,
            );
            match grant {
                Ok(grant) => {
                    let view = grant.view(now);
                    audit_computer(
                        &st,
                        "computer.grant.created",
                        Some(&session_id),
                        json!({
                            "grantId": view.grant_id,
                            "appKey": view.app_key,
                            "scope": view.scope,
                            "origin": if agent_origin { "agent" } else { "user" },
                            "inputPolicy": view.input_policy,
                            "capture": view.capture,
                            "actionBudget": view.remaining_budget,
                        }),
                    );
                    if !agent_origin {
                        // The user asking for it again is the clearest possible
                        // end to their own Stop.
                        st.computer_stopped_at = None;
                    }
                    st.computer_grant = Some(grant);
                    Ok(serde_json::to_value(view)
                        .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?)
                }
                Err(refusal) => {
                    audit_computer(
                        &st,
                        "computer.grant.refused",
                        Some(&session_id),
                        json!({ "code": refusal.code() }),
                    );
                    Err(refusal_err(refusal))
                }
            }
        }

        "computer.grantRevoke" => {
            let mut st = state.lock().await;
            let reason = string_param(&params, "reason").unwrap_or_else(|| "user".into());
            if reason == "user" {
                // Recorded even when there is nothing to revoke: Stop has to
                // hold against the next automatic mint either way.
                st.computer_stopped_at = Some(Instant::now());
            }
            let Some(grant) = st.computer_grant.as_mut() else {
                // Revoking nothing is success: the caller's intent is satisfied.
                return Ok(json!({ "revoked": false }));
            };
            let grant_id = grant.grant_id.clone();
            let session_id = grant.session_id.clone();
            policy::revoke(grant, false);
            audit_computer(
                &st,
                "computer.grant.revoked",
                Some(&session_id),
                json!({ "grantId": grant_id, "reason": reason }),
            );
            st.computer_grant = None;
            Ok(json!({ "revoked": true }))
        }

        "computer.grantDescribe" => {
            let now = Instant::now();
            let mut st = state.lock().await;
            let Some(grant) = st.computer_grant.as_mut() else {
                return Ok(json!({ "grant": Value::Null }));
            };
            if grant.expired_at(now) {
                let view = grant.view(now);
                st.computer_grant = None;
                return Ok(json!({ "grant": view }));
            }
            Ok(json!({ "grant": grant.view(now) }))
        }

        "computer.inspect" => {
            let grant_id =
                string_param(&params, "grantId").ok_or_else(|| invalid("grantId is required"))?;
            let session_id = string_param(&params, "sessionId");
            // Naming a window is how a desktop grant reads the rest of the
            // screen. The bind runs the refusals again and moves the revision,
            // so the elements this call returns are the only ones it describes.
            let target_id = string_param(&params, "targetId");
            let expected_revision = params
                .get("expectedRevision")
                .and_then(Value::as_u64)
                .map(|value| value as u32);
            let now = Instant::now();
            let denylist = denylist_from_settings(&state).await;
            let mut st = state.lock().await;
            let grant = policy::usable_grant(
                st.computer_grant.as_mut(),
                &grant_id,
                session_id.as_deref(),
                now,
            )
            .map_err(refusal_err)?;
            let before = grant.target.target_id.clone();
            let inspection = policy::inspect_bound(
                desktop.as_ref(),
                grant,
                &denylist,
                target_id.as_deref(),
                expected_revision,
                now,
            )
            .map_err(refusal_err)?;
            // Covers both a named rebind and the fallback inside `refresh`:
            // which application the grant moved to is exactly the identity the
            // audit trail is for, and no window text goes with it.
            let rebound = (grant.target.target_id != before)
                .then(|| (grant.grant_id.clone(), grant.target.app_key.clone()));
            if let Some((grant_id, app_key)) = rebound {
                audit_computer(
                    &st,
                    "computer.grant.rebound",
                    session_id.as_deref(),
                    json!({ "grantId": grant_id, "appKey": app_key }),
                );
            }
            Ok(serde_json::to_value(inspection)
                .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?)
        }

        "computer.ocr" => {
            if !settings_enabled(&state).await {
                return Err(refusal_err(Refusal::Disabled));
            }
            let grant_id =
                string_param(&params, "grantId").ok_or_else(|| invalid("grantId is required"))?;
            let session_id = string_param(&params, "sessionId");
            let png_base64 = string_param(&params, "pngBase64")
                .ok_or_else(|| invalid("pngBase64 is required"))?;
            let max_encoded = (computer::ocr::MAX_OCR_IMAGE_BYTES / 3 + 1) * 4 + 64;
            if png_base64.len() > max_encoded {
                return Err(invalid("pngBase64 exceeds size limit"));
            }
            let now = Instant::now();
            {
                let mut st = state.lock().await;
                let grant = policy::usable_grant(
                    st.computer_grant.as_mut(),
                    &grant_id,
                    session_id.as_deref(),
                    now,
                )
                .map_err(refusal_err)?;
                if grant.capture != CaptureMode::A11yAndPixels {
                    return Err(refusal_err(Refusal::ScopeViolation));
                }
                if desktop.secure_input_active() {
                    return Err(refusal_err(Refusal::SecureInputRefused));
                }
                grant.last_activity = now;
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(png_base64.as_bytes())
                .map_err(|_| invalid("pngBase64 is not valid base64"))?;
            let boxes = tokio::task::spawn_blocking(move || computer::ocr::recognize_png(&bytes))
                .await
                .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?
                .map_err(|error| rpc_err(1000, error, "COMPUTER_ACTION_REJECTED"))?;
            Ok(json!({ "boxes": boxes }))
        }

        "computer.act" => {
            let grant_id =
                string_param(&params, "grantId").ok_or_else(|| invalid("grantId is required"))?;
            let session_id = string_param(&params, "sessionId");
            let expected_revision = params
                .get("expectedRevision")
                .and_then(Value::as_u64)
                .map(|value| value as u32);
            let action: Action = serde_json::from_value(
                params
                    .get("action")
                    .cloned()
                    .ok_or_else(|| invalid("action is required"))?,
            )
            .map_err(|error| invalid(&format!("action is invalid: {error}")))?;
            let now = Instant::now();
            let denylist = denylist_from_settings(&state).await;
            let mut st = state.lock().await;
            if let Some(owner) = st
                .computer_grant
                .as_ref()
                .map(|grant| grant.session_id.clone())
            {
                require_agent_session(&st, &owner)?;
            }
            let grant = policy::usable_grant(
                st.computer_grant.as_mut(),
                &grant_id,
                session_id.as_deref(),
                now,
            )
            .map_err(refusal_err)?;
            let owner = grant.session_id.clone();
            let app_key = grant.target.app_key.clone();
            let result = policy::act(
                desktop.as_ref(),
                grant,
                &denylist,
                expected_revision,
                &action,
                now,
            );
            match result {
                Ok(outcome) => {
                    // The audit line records identity and shape, never content:
                    // typed text appears as a length, and no pixels are stored.
                    audit_computer(
                        &st,
                        "computer.act",
                        Some(&owner),
                        json!({
                            "grantId": outcome.grant_id,
                            "appKey": app_key,
                            "action": action.kind.map(|kind| kind.as_str()),
                            "uid": action.uid,
                            "textLength": action.text.as_ref().map(|text| text.chars().count()),
                            "dispatched": outcome.dispatched,
                            "remainingBudget": outcome.remaining_budget,
                        }),
                    );
                    if outcome.remaining_budget == Some(0) {
                        st.computer_grant = None;
                    }
                    Ok(serde_json::to_value(outcome)
                        .map_err(|error| rpc_err(1000, error.to_string(), "INTERNAL"))?)
                }
                Err(refusal) => {
                    audit_computer(
                        &st,
                        "computer.act.refused",
                        Some(&owner),
                        json!({
                            "grantId": grant_id,
                            "appKey": app_key,
                            "action": action.kind.map(|kind| kind.as_str()),
                            "code": refusal.code(),
                        }),
                    );
                    // A refusal that ended the grant must not leave a dead one
                    // behind for the next caller to trip over.
                    if matches!(refusal, Refusal::ScopeViolation | Refusal::GrantExpired) {
                        st.computer_grant = None;
                    }
                    Err(refusal_err(refusal))
                }
            }
        }

        _ => Err(rpc_err(
            -32601,
            format!("method not found: {method}"),
            "NOT_FOUND",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions;

    #[test]
    fn computer_use_session_gate_allows_agent_and_staged_goal_only() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::open(dir.path()).unwrap();

        let agent = sessions::create_session(&state.db, Some("Agent".into()), Some("agent".into()), None, None, None).unwrap();
        assert!(require_agent_session(&state, &agent.id).is_ok());

        let plan = sessions::create_session(&state.db, Some("Plan".into()), Some("plan".into()), None, None, None).unwrap();
        assert_eq!(
            require_agent_session(&state, &plan.id).unwrap_err().data.unwrap()["errorCode"],
            "TOOL_DISABLED_IN_PLAN"
        );

        let legacy_goal = sessions::create_session(&state.db, Some("Legacy Goal".into()), Some("goal".into()), None, None, None).unwrap();
        assert_eq!(
            require_agent_session(&state, &legacy_goal.id).unwrap_err().data.unwrap()["errorCode"],
            "TOOL_DISABLED_IN_PLAN"
        );

        let goal_snapshot = json!({
            "version": 1,
            "id": "goal",
            "label": "Goal",
            "permission": "agent",
            "returnTo": "agent",
            "stages": [{
                "id": "work",
                "permission": "agent",
                "loop": true,
                "exit": []
            }]
        });
        let staged_goal = sessions::create_session_with_mode_snapshot(
            &state.db,
            sessions::SessionCreateOptions {
                title: Some("Staged Goal".into()),
                mode: Some("goal".into()),
                provider_id: None,
                model_id: None,
                project_path: Some(dir.path().to_string_lossy().into_owned()),
                thinking_level: None,
                permission_mode: None,
                fast_mode: false,
            },
            Some(&goal_snapshot),
        )
        .unwrap();
        assert!(require_agent_session(&state, &staged_goal.id).is_ok());

        let custom_snapshot = json!({
            "version": 1,
            "id": "review",
            "label": "Review",
            "permission": "agent",
            "returnTo": "agent",
            "stages": []
        });
        let custom = sessions::create_session_with_mode_snapshot(
            &state.db,
            sessions::SessionCreateOptions {
                title: Some("Custom".into()),
                mode: Some("review".into()),
                provider_id: None,
                model_id: None,
                project_path: None,
                thinking_level: None,
                permission_mode: None,
                fast_mode: false,
            },
            Some(&custom_snapshot),
        )
        .unwrap();
        assert_eq!(
            require_agent_session(&state, &custom.id).unwrap_err().data.unwrap()["errorCode"],
            "TOOL_DISABLED_IN_PLAN"
        );
    }

    #[tokio::test]
    async fn computer_ocr_rpc_refuses_when_disabled_or_under_a11y_only_grant() {
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(Mutex::new(AppState::open(dir.path()).unwrap()));

        // Disabled by default -> COMPUTER_DISABLED.
        let disabled = handle(
            Arc::clone(&state),
            "computer.ocr",
            json!({ "grantId": "cug_1", "pngBase64": "iVBORw0KGgo=" }),
        )
        .await
        .unwrap_err();
        assert_eq!(disabled.data.unwrap()["errorCode"], "COMPUTER_DISABLED");

        // Enable computer use and install an a11y-only grant -> COMPUTER_SCOPE_VIOLATION.
        {
            let mut st = state.lock().await;
            st.db
                .set_setting("app", &json!({ "computerUse": { "enabled": true } }))
                .unwrap();
            let now = Instant::now();
            st.computer_grant = Some(computer::Grant {
                grant_id: "cug_a11y".into(),
                revision: 1,
                scope: computer::GrantScope::Desktop,
                target: computer::TargetRef {
                    target_id: "1:1".into(),
                    pid: 1,
                    window: 1,
                    app_key: "example".into(),
                },
                target_label: "Example".into(),
                bounds: computer::Rect {
                    x: 0.0,
                    y: 0.0,
                    width: 400.0,
                    height: 300.0,
                },
                input_policy: InputPolicy::AutonomousInScope,
                capture: CaptureMode::A11yOnly,
                remaining_budget: Some(5),
                session_id: "s1".into(),
                created_at: chrono::Utc::now().to_rfc3339(),
                last_activity: now,
                idle_expiry: Duration::from_secs(60),
                state: computer::GrantState::Active,
            });
        }

        let scope_err = handle(
            Arc::clone(&state),
            "computer.ocr",
            json!({ "grantId": "cug_a11y", "sessionId": "s1", "pngBase64": "iVBORw0KGgo=" }),
        )
        .await
        .unwrap_err();
        assert_eq!(scope_err.data.unwrap()["errorCode"], "COMPUTER_SCOPE_VIOLATION");
    }
}
