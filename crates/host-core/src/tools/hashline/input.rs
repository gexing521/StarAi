//! Normalize the two supported Edit shapes before the usual hashline checks.
use super::{normalize_file, split_lines, tag_of_lf_text, ToolError};
use serde_json::{json, Value};

pub(in crate::tools) fn edit_input(
    args: &Value,
    path: &str,
    live: &[u8],
) -> Result<(String, String), ToolError> {
    let optional_text = |field| match args.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.as_str())),
        _ => Err(ToolError::new(
            "INVALID_ARGUMENT",
            format!("{field} must be a string"),
        )),
    };
    let tag = optional_text("tag")?;
    let ops = optional_text("ops")?;
    // Strict tool schemas sometimes fill every optional string, including
    // tag and ops. Never reinterpret a nonempty operation, even on parse failure.
    if ops.is_none_or(|v| v.trim().is_empty()) {
        if let (Some(old), Some(new)) = (
            args.get("old_string")
                .and_then(Value::as_str)
                .filter(|v| !v.is_empty()),
            args.get("new_string").and_then(Value::as_str),
        ) {
            let file = normalize_file(live);
            let live_tag = tag_of_lf_text(&file.text);
            if let Some(expected) = tag.filter(|v| !v.is_empty()) {
                if expected.len() != 4 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err(ToolError::new(
                        "EDIT_TAG_REQUIRED",
                        "Use the four hexadecimal digits from Read",
                    ));
                }
                if !expected.eq_ignore_ascii_case(&live_tag) {
                    return Err(ToolError::new("EDIT_TAG_MISMATCH",
                        "The file changed since the supplied tag. Read it and regenerate the replacement.")
                        .with_extra(json!({ "liveTag": live_tag, "expectedTag": expected })));
                }
            }
            let Some(start) = file.text.find(old) else {
                return Err(ToolError::new(
                    "EDIT_LEGACY_MATCH_FAILED",
                    format!(
                        "old_string not found in {path}. Read the current file before retrying"
                    ),
                ));
            };
            // Count overlapping matches too, e.g. "aa" in "aaa".
            if file.text.rfind(old) != Some(start) {
                return Err(ToolError::new("EDIT_LEGACY_MATCH_FAILED",
                    format!("old_string must match exactly once in {path}. Include more surrounding text")));
            }
            let ops = legacy_replace_ops(&file.text, start, old, new).ok_or_else(|| {
                ToolError::new("EDIT_NO_CHANGE", "Replacement leaves the file unchanged")
            })?;
            return Ok((live_tag, ops));
        }
    }
    let tag = tag.ok_or_else(|| {
        ToolError::new(
            "EDIT_TAG_REQUIRED",
            "tag required; pass the 4-hex tag from the latest Read, Grep, Write, or Edit",
        )
    })?;
    let ops = ops.ok_or_else(|| ToolError::new("INVALID_ARGUMENT", "ops required"))?;
    Ok((tag.to_owned(), ops.to_owned()))
}

/// Lower a legacy `old_string`/`new_string` replacement to one line-anchored op.
///
/// The match may start or end mid-line (#1106), so the op is derived from the
/// full substring result and anchors only the lines that actually differ;
/// returns `None` when the replacement changes nothing.
fn legacy_replace_ops(text: &str, start: usize, old: &str, new: &str) -> Option<String> {
    let replaced = format!("{}{new}{}", &text[..start], &text[start + old.len()..]);
    let old_lines = split_lines(text);
    let new_lines = split_lines(&replaced);
    let prefix = old_lines
        .iter()
        .zip(&new_lines)
        .take_while(|(old, new)| old == new)
        .count();
    let suffix = old_lines[prefix..]
        .iter()
        .rev()
        .zip(new_lines[prefix..].iter().rev())
        .take_while(|(old, new)| old == new)
        .count();
    let old_end = old_lines.len() - suffix;
    let new_span = &new_lines[prefix..new_lines.len() - suffix];
    let first = prefix + 1;
    let mut ops = if prefix == old_end {
        if new_span.is_empty() {
            return None;
        }
        if prefix == 0 {
            "PUT <1:\n".to_string()
        } else {
            format!("PUT >{prefix}:\n")
        }
    } else if new_span.is_empty() {
        return Some(format!("CUT {first}.={old_end}\n"));
    } else {
        format!("PUT {first}.={old_end}:\n")
    };
    for line in new_span {
        ops.push('+');
        ops.push_str(line);
        ops.push('\n');
    }
    Some(ops)
}
