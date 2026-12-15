use serde_json::{json, Value};

use super::{rpc_err, JsonRpcError};
use crate::employee_knowledge;

fn parse_roots(params: &Value) -> Result<Vec<String>, JsonRpcError> {
    let Some(items) = params.get("roots").and_then(Value::as_array) else {
        return Err(rpc_err(1002, "roots array required", "INVALID_PARAMS"));
    };
    Ok(items
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect())
}

pub(super) fn knowledge_index(params: &Value) -> Result<Value, JsonRpcError> {
    let roots = parse_roots(params)?;
    let entries = employee_knowledge::index_knowledge(&roots);
    Ok(json!({ "entries": entries }))
}

pub(super) fn knowledge_search(params: &Value) -> Result<Value, JsonRpcError> {
    let roots = parse_roots(params)?;
    let query = params
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let limit = params
        .get("limit")
        .and_then(Value::as_u64)
        .map(|n| n as usize);
    let hits = employee_knowledge::search_knowledge(&roots, query, limit);
    Ok(json!({ "hits": hits }))
}

pub(super) fn knowledge_read(params: &Value) -> Result<Value, JsonRpcError> {
    let roots = parse_roots(params)?;
    let path = params
        .get("path")
        .and_then(Value::as_str)
        .ok_or_else(|| rpc_err(1002, "path required", "INVALID_PARAMS"))?;
    let start_line = params
        .get("startLine")
        .and_then(Value::as_u64)
        .map(|n| n as usize);
    let max_lines = params
        .get("maxLines")
        .and_then(Value::as_u64)
        .map(|n| n as usize);
    let result = employee_knowledge::read_knowledge_file(&roots, path, start_line, max_lines)
        .map_err(|err| rpc_err(1003, err.to_string(), "KNOWLEDGE_ERROR"))?;
    Ok(json!({ "file": result }))
}
