use serde_json::{json, Value};

use super::{rpc_err, JsonRpcError};
use crate::db::Database;

fn required_str<'a>(params: &'a Value, key: &str) -> Result<&'a str, JsonRpcError> {
    params
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| rpc_err(1002, format!("{key} required"), "INVALID_PARAMS"))
}

pub(super) fn get(db: &Database, params: &Value) -> Result<Value, JsonRpcError> {
    let session_id = required_str(params, "sessionId")?;
    let run = db
        .group_run_get(session_id)
        .map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))?;
    Ok(json!({ "run": run }))
}

pub(super) fn list(db: &Database) -> Result<Value, JsonRpcError> {
    let runs = db
        .group_run_list_active_or_resumable()
        .map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))?;
    Ok(json!({ "runs": runs }))
}

pub(super) fn upsert(db: &Database, params: &Value) -> Result<Value, JsonRpcError> {
    let session_id = required_str(params, "sessionId")?;
    let run_id = required_str(params, "runId")?;
    let status = required_str(params, "status")?;
    let config_key = params
        .get("configKey")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let seq = params.get("seq").and_then(Value::as_i64).unwrap_or(0);
    let request_id = params.get("requestId").and_then(Value::as_str);
    let state = params
        .get("state")
        .filter(|v| v.is_object())
        .ok_or_else(|| rpc_err(1002, "state object required", "INVALID_PARAMS"))?;
    let resume = params.get("resume").filter(|v| !v.is_null());
    let waiting = params.get("waiting").filter(|v| !v.is_null());
    let tool_state = params.get("toolState").filter(|v| !v.is_null());
    let allow_replace = params
        .get("allowReplace")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let accepted = db
        .group_run_upsert(
            session_id,
            run_id,
            seq,
            status,
            request_id,
            config_key,
            state,
            resume,
            waiting,
            tool_state,
            allow_replace,
        )
        .map_err(|e| rpc_err(1002, e.to_string(), "INVALID_PARAMS"))?;
    Ok(json!({ "ok": accepted, "stale": !accepted }))
}

pub(super) fn delete(db: &Database, params: &Value) -> Result<Value, JsonRpcError> {
    let session_id = required_str(params, "sessionId")?;
    let deleted = db
        .group_run_delete(session_id)
        .map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))?;
    Ok(json!({ "ok": deleted }))
}
