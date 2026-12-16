use serde_json::{json, Value};
use tokio::sync::Mutex;

use super::{rpc_err, AppState, JsonRpcError};

pub(super) async fn group(state: &Mutex<AppState>, params: &Value) -> Result<Value, JsonRpcError> {
    let id = params["sessionId"].as_str().unwrap_or_default();
    let terms = params["terms"]
        .as_array()
        .into_iter()
        .flatten()
        .take(10)
        .filter_map(|v| v.as_str().map(str::to_owned))
        .collect::<Vec<_>>();
    let decisions = params["decisions"].as_bool().unwrap_or(false);
    let st = state.lock().await;
    crate::session_search::group_matches(&st.db, id, &terms, decisions)
        .map(|hits| json!({ "hits": hits }))
        .map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))
}

pub(super) async fn sessions(
    state: &Mutex<AppState>,
    params: &Value,
) -> Result<Value, JsonRpcError> {
    let query = params.get("query").and_then(|v| v.as_str()).unwrap_or("");
    if query.chars().count() > 500 {
        return Err(rpc_err(
            1001,
            "query exceeds 500 characters",
            "INVALID_ARGUMENT",
        ));
    }
    let offset = params.get("offset").and_then(|v| v.as_i64()).unwrap_or(0);
    // The desktop merges this cursor with the sidecar's cursorless
    // native catalog, so it asks for the whole prefix in one reply
    // instead of walking the query from the beginning once per page.
    // The default keeps the thirty-row contract for every other
    // caller, and host-core clamps the request to a bounded maximum.
    let limit = params
        .get("limit")
        .and_then(|v| v.as_i64())
        .unwrap_or(crate::session_search::SEARCH_PAGE_SIZE);
    let st = state.lock().await;
    let page = crate::session_search::search(&st.db, query, offset, limit)
        .map_err(|e| rpc_err(1000, e.to_string(), "INTERNAL"))?;
    Ok(json!(page))
}
