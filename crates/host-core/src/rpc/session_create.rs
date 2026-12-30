use super::*;

/// Only a local direct Agent can be owned by a board. Ownership is immutable.
pub(super) fn create(
    db: &crate::db::Database,
    params: &Value,
    thinking_level: Option<String>,
    permission_mode: Option<String>,
    fast_mode: bool,
) -> Result<sessions::SessionSummary, JsonRpcError> {
    // Reject retired identities before creating a row, worktree or mode snapshot.
    if params.get("sessionKind").is_some_and(|v| v != "direct")
        || params.get("employeeId").is_some_and(|v| !v.is_null())
        || params.get("groupConfig").is_some_and(|v| !v.is_null())
    {
        return Err(rpc_err(
            1002,
            "Only direct sessions can be created",
            "INVALID_PARAMS",
        ));
    }
    let text = |key: &str| params.get(key).and_then(Value::as_str).map(str::to_owned);
    let canvas_id = if let Some(value) = params.get("canvasId") {
        let id = value.as_str().unwrap_or_default();
        if id.is_empty()
            || id.len() > 160
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            || params.get("mode").is_some_and(|v| v != "agent")
            || params.get("isolated").and_then(Value::as_bool) == Some(true)
            || text("projectPath").is_some_and(|path| path.starts_with("remote-project:"))
        {
            return Err(rpc_err(1002, "Invalid canvas session", "INVALID_PARAMS"));
        }
        Some(id.to_owned())
    } else {
        None
    };
    sessions::create_scoped_session(
        db,
        sessions::SessionCreateOptions {
            title: text("title"),
            mode: text("mode"),
            provider_id: text("providerId"),
            model_id: text("modelId"),
            project_path: text("projectPath"),
            thinking_level,
            permission_mode,
            fast_mode,
        },
        params.get("modeSnapshot"),
        canvas_id,
    )
    .map_err(modes_rpc::error)
}
