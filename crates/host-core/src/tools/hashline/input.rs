//! Normalize the two supported Edit shapes before the usual hashline checks.
use super::parse::MAX_OPS_PER_CALL;
use super::tag::{parse_section_header, to_lf};
use super::{normalize_file, split_lines, tag_of_lf_text, ToolError};
use serde_json::{json, Value};

#[derive(Debug, Clone)]
struct MatchedSpan {
    start: usize,
    end: usize,
    replacement: String,
}

#[derive(Debug, Clone, Copy)]
struct LineSpan<'a> {
    line: &'a str,
    start: usize,
    content_end: usize,
    full_end: usize,
}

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
    let optional_bool = |field| match args.get(field) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(flag)) => Ok(Some(*flag)),
        _ => Err(ToolError::new(
            "INVALID_ARGUMENT",
            format!("{field} must be a boolean"),
        )),
    };
    let tag = optional_text("tag")?;
    let ops = optional_text("ops")?;
    // Strict tool schemas sometimes fill every optional string, including
    // tag and ops. Never reinterpret a nonempty operation, even on parse failure.
    if ops.is_none_or(|v| v.trim().is_empty()) {
        if let (Some(raw_old), Some(raw_new)) = (
            args.get("old_string")
                .and_then(Value::as_str)
                .filter(|v| !v.is_empty()),
            args.get("new_string").and_then(Value::as_str),
        ) {
            let replace_all = match optional_bool("replace_all")? {
                Some(flag) => flag,
                None => optional_bool("replaceAll")?.unwrap_or(false),
            };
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
                    return Err(ToolError::new(
                        "EDIT_TAG_MISMATCH",
                        "The file changed since the supplied tag. Read it and regenerate the replacement.",
                    )
                    .with_extra(json!({ "liveTag": live_tag, "expectedTag": expected })));
                }
            }
            let old = to_lf(raw_old);
            let new = to_lf(raw_new);
            let matches = resolve_legacy_matches(&file.text, &old, &new, replace_all, path)?;
            let lowered = spans_to_anchored_ops(&file.text, &matches).ok_or_else(|| {
                ToolError::new("EDIT_NO_CHANGE", "Replacement leaves the file unchanged")
            })?;
            return Ok((live_tag, lowered));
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

fn line_spans(text: &str) -> Vec<LineSpan<'_>> {
    if text.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut offset = 0usize;
    for chunk in text.split_inclusive('\n') {
        let has_nl = chunk.ends_with('\n');
        let line = if has_nl {
            &chunk[..chunk.len() - 1]
        } else {
            chunk
        };
        let content_end = offset + line.len();
        let full_end = offset + chunk.len();
        out.push(LineSpan {
            line,
            start: offset,
            content_end,
            full_end,
        });
        offset = full_end;
    }
    out
}

fn line_number_at_byte(spans: &[LineSpan<'_>], byte_offset: usize) -> usize {
    match spans.binary_search_by(|span| {
        if byte_offset < span.start {
            std::cmp::Ordering::Greater
        } else if byte_offset >= span.full_end {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Equal
        }
    }) {
        Ok(idx) => idx + 1,
        Err(idx) => idx.max(1).min(spans.len().max(1)),
    }
}

fn ambiguous_match_error(path: &str, match_lines: &[usize]) -> ToolError {
    let count = match_lines.len();
    let mut unique_lines: Vec<usize> = Vec::new();
    for &line in match_lines {
        if unique_lines.last().copied() != Some(line) {
            unique_lines.push(line);
        }
    }
    let preview: Vec<String> = unique_lines.iter().take(5).map(usize::to_string).collect();
    let suffix = if unique_lines.len() > 5 { ", ..." } else { "" };
    let where_hint = if preview.is_empty() {
        String::new()
    } else {
        format!(" (lines {}{suffix})", preview.join(", "))
    };
    ToolError::new(
        "EDIT_LEGACY_MATCH_FAILED",
        format!(
            "old_string matched {count} locations in {path}{where_hint}. Include more surrounding text to make old_string unique, or set replace_all: true"
        ),
    )
}

fn not_found_error(path: &str) -> ToolError {
    ToolError::new(
        "EDIT_LEGACY_MATCH_FAILED",
        format!("old_string not found in {path}. Read the current file before retrying"),
    )
}

fn rtrim_ws(line: &str) -> &str {
    line.trim_end_matches([' ', '\t'])
}

/// Multi-tier deterministic resolver for `old_string` -> `new_string`:
/// 1. Exact LF-normalized substring match (unique, or all non-overlapping with `replace_all`).
/// 2. Line-level trailing-whitespace-insensitive match (`[ \t]` at line ends).
/// 3. Uniform block indentation-offset match (single multi-line block only; re-indents `new_string`).
/// 4. Pasted `Read` window (`[path#TAG]` + consecutive `N:` prefixes) stripped fallback.
fn resolve_legacy_matches(
    text: &str,
    old: &str,
    new: &str,
    replace_all: bool,
    path: &str,
) -> Result<Vec<MatchedSpan>, ToolError> {
    if old.is_empty() {
        return Err(not_found_error(path));
    }
    let spans = line_spans(text);
    if let Some(found) = try_exact_matches(text, &spans, old, new, replace_all, path)? {
        return Ok(found);
    }
    if let Some(found) = try_trimmed_line_matches(&spans, old, new, replace_all, path)? {
        return Ok(found);
    }
    if !replace_all {
        if let Some(found) = try_indented_block_match(&spans, old, new, path)? {
            return Ok(found);
        }
    }
    if let Some((clean_old, first_line_no)) = strip_consecutive_read_prefixes(old) {
        let clean_new = strip_matching_new_read_prefixes(new, first_line_no);
        if let Some(found) =
            try_exact_matches(text, &spans, &clean_old, &clean_new, replace_all, path)?
        {
            return Ok(found);
        }
        if let Some(found) =
            try_trimmed_line_matches(&spans, &clean_old, &clean_new, replace_all, path)?
        {
            return Ok(found);
        }
    }
    Err(not_found_error(path))
}

fn try_exact_matches(
    text: &str,
    spans: &[LineSpan<'_>],
    old: &str,
    new: &str,
    replace_all: bool,
    path: &str,
) -> Result<Option<Vec<MatchedSpan>>, ToolError> {
    let Some(first_start) = text.find(old) else {
        return Ok(None);
    };
    if !replace_all {
        // Count overlapping matches too, e.g. "aa" in "aaa".
        let last_start = text.rfind(old).unwrap_or(first_start);
        if last_start != first_start {
            let mut match_lines: Vec<usize> = text
                .match_indices(old)
                .map(|(offset, _)| line_number_at_byte(spans, offset))
                .collect();
            if match_lines.len() < 2 {
                match_lines.push(line_number_at_byte(spans, last_start));
            }
            return Err(ambiguous_match_error(path, &match_lines));
        }
        return Ok(Some(vec![MatchedSpan {
            start: first_start,
            end: first_start + old.len(),
            replacement: new.to_string(),
        }]));
    }
    let found: Vec<MatchedSpan> = text
        .match_indices(old)
        .map(|(offset, _)| MatchedSpan {
            start: offset,
            end: offset + old.len(),
            replacement: new.to_string(),
        })
        .collect();
    Ok((!found.is_empty()).then_some(found))
}

fn try_trimmed_line_matches(
    spans: &[LineSpan<'_>],
    old: &str,
    new: &str,
    replace_all: bool,
    path: &str,
) -> Result<Option<Vec<MatchedSpan>>, ToolError> {
    let old_has_trailing_nl = old.ends_with('\n');
    let old_body = old.strip_suffix('\n').unwrap_or(old);
    if old_body.is_empty() || spans.is_empty() {
        return Ok(None);
    }
    let old_lines: Vec<&str> = old_body.split('\n').collect();
    if old_lines.len() > spans.len() || !old_lines.iter().any(|l| !l.trim().is_empty()) {
        return Ok(None);
    }

    let mut found: Vec<(usize, MatchedSpan)> = Vec::new();
    let max_start = spans.len() - old_lines.len();
    let mut idx = 0usize;
    while idx <= max_start {
        let last_span = spans[idx + old_lines.len() - 1];
        let nl_ok = !old_has_trailing_nl || last_span.full_end > last_span.content_end;
        if nl_ok
            && (0..old_lines.len()).all(|k| rtrim_ws(spans[idx + k].line) == rtrim_ws(old_lines[k]))
        {
            let end = if old_has_trailing_nl {
                last_span.full_end
            } else {
                last_span.content_end
            };
            found.push((
                idx + 1,
                MatchedSpan {
                    start: spans[idx].start,
                    end,
                    replacement: new.to_string(),
                },
            ));
            if replace_all {
                idx += old_lines.len();
                continue;
            }
        }
        idx += 1;
    }

    if found.is_empty() {
        return Ok(None);
    }
    if !replace_all && found.len() > 1 {
        let lines: Vec<usize> = found.iter().map(|(line, _)| *line).collect();
        return Err(ambiguous_match_error(path, &lines));
    }
    Ok(Some(found.into_iter().map(|(_, span)| span).collect()))
}

fn common_leading_indent<'a>(lines: &[&'a str]) -> Option<&'a str> {
    let mut indent_char: Option<u8> = None;
    let mut shortest: Option<&'a str> = None;
    for &line in lines {
        let trimmed = line.trim_matches([' ', '\t']);
        if trimmed.is_empty() {
            continue;
        }
        let ws_len = line.len() - line.trim_start_matches([' ', '\t']).len();
        let prefix = &line[..ws_len];
        for &b in prefix.as_bytes() {
            match indent_char {
                None => indent_char = Some(b),
                Some(existing) if existing == b => {}
                Some(_) => return None, // Decline mixed spaces + tabs.
            }
        }
        shortest = Some(match shortest {
            None => prefix,
            Some(prev) if prefix.len() < prev.len() => prefix,
            Some(prev) => prev,
        });
    }
    shortest
}

fn reindent_replacement(new: &str, old_indent: &str, live_indent: &str) -> String {
    if new.is_empty() || old_indent == live_indent {
        return new.to_string();
    }
    let indent_byte = live_indent
        .as_bytes()
        .first()
        .or_else(|| old_indent.as_bytes().first())
        .copied()
        .unwrap_or(b' ');
    let indent_unit = char::from(indent_byte);
    let delta = live_indent.len() as isize - old_indent.len() as isize;
    let parts: Vec<String> = new
        .split('\n')
        .map(|seg| {
            if seg.trim_matches([' ', '\t']).is_empty() {
                return seg.to_string();
            }
            if !old_indent.is_empty() && seg.starts_with(old_indent) {
                return format!("{live_indent}{}", &seg[old_indent.len()..]);
            }
            if delta > 0 {
                let extra: String = std::iter::repeat_n(indent_unit, delta as usize).collect();
                format!("{extra}{seg}")
            } else {
                let remove = (-delta) as usize;
                let removable = seg
                    .as_bytes()
                    .iter()
                    .take(remove)
                    .take_while(|&&b| b == indent_byte)
                    .count();
                seg[removable..].to_string()
            }
        })
        .collect();
    parts.join("\n")
}

fn try_indented_block_match(
    spans: &[LineSpan<'_>],
    old: &str,
    new: &str,
    path: &str,
) -> Result<Option<Vec<MatchedSpan>>, ToolError> {
    let old_has_trailing_nl = old.ends_with('\n');
    let old_body = old.strip_suffix('\n').unwrap_or(old);
    let old_lines: Vec<&str> = old_body.split('\n').collect();
    if old_lines.len() < 2 || old_lines.len() > spans.len() {
        return Ok(None);
    }
    let non_blank_chars: usize = old_lines
        .iter()
        .map(|l| l.trim_matches([' ', '\t']).len())
        .sum();
    if non_blank_chars < 6 {
        return Ok(None);
    }
    let Some(old_indent) = common_leading_indent(&old_lines) else {
        return Ok(None);
    };

    let mut found: Vec<(usize, MatchedSpan)> = Vec::new();
    let mut window_buf: Vec<&str> = Vec::with_capacity(old_lines.len());
    for idx in 0..=(spans.len() - old_lines.len()) {
        let last_span = spans[idx + old_lines.len() - 1];
        if old_has_trailing_nl && last_span.full_end == last_span.content_end {
            continue;
        }
        let blanks_align = (0..old_lines.len()).all(|k| {
            spans[idx + k].line.trim_matches([' ', '\t']).is_empty()
                == old_lines[k].trim_matches([' ', '\t']).is_empty()
        });
        if !blanks_align {
            continue;
        }
        window_buf.clear();
        for k in 0..old_lines.len() {
            window_buf.push(spans[idx + k].line);
        }
        let Some(live_indent) = common_leading_indent(&window_buf) else {
            continue;
        };
        if !old_indent.is_empty()
            && !live_indent.is_empty()
            && old_indent.as_bytes()[0] != live_indent.as_bytes()[0]
        {
            continue;
        }
        let rel_matches = (0..old_lines.len()).all(|k| {
            let live_line = window_buf[k];
            if live_line.trim_matches([' ', '\t']).is_empty() {
                return true;
            }
            rtrim_ws(&live_line[live_indent.len()..]) == rtrim_ws(&old_lines[k][old_indent.len()..])
        });
        if !rel_matches {
            continue;
        }
        let end = if old_has_trailing_nl {
            last_span.full_end
        } else {
            last_span.content_end
        };
        found.push((
            idx + 1,
            MatchedSpan {
                start: spans[idx].start,
                end,
                replacement: reindent_replacement(new, old_indent, live_indent),
            },
        ));
    }

    if found.is_empty() {
        return Ok(None);
    }
    if found.len() > 1 {
        let lines: Vec<usize> = found.iter().map(|(line, _)| *line).collect();
        return Err(ambiguous_match_error(path, &lines));
    }
    Ok(Some(found.into_iter().map(|(_, span)| span).collect()))
}

fn parse_numbered_line(line: &str) -> Option<(u32, &str)> {
    let (digits, rest) = line.split_once(':')?;
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let number = digits.parse::<u32>().ok()?;
    (number >= 1).then_some((number, rest))
}

fn strip_consecutive_read_prefixes(input: &str) -> Option<(String, u32)> {
    let trailing_nl = input.ends_with('\n');
    let body = input.strip_suffix('\n').unwrap_or(input);
    if body.is_empty() {
        return None;
    }
    let mut lines: Vec<&str> = body.split('\n').collect();
    let had_header = lines
        .first()
        .copied()
        .is_some_and(|first| parse_section_header(first).is_some());
    if had_header {
        lines.remove(0);
    }
    if lines.is_empty() || (!had_header && lines.len() < 2) {
        return None;
    }
    let mut expected: Option<u32> = None;
    let mut first_no = 0u32;
    let mut stripped = Vec::with_capacity(lines.len());
    for line in lines {
        let (num, rest) = parse_numbered_line(line)?;
        match expected {
            None => {
                first_no = num;
                expected = num.checked_add(1);
            }
            Some(exp) if num == exp => {
                expected = num.checked_add(1);
            }
            _ => return None,
        }
        stripped.push(rest);
    }
    let mut out = stripped.join("\n");
    if trailing_nl {
        out.push('\n');
    }
    Some((out, first_no))
}

fn strip_matching_new_read_prefixes(new: &str, expected_start: u32) -> String {
    if new.is_empty() {
        return String::new();
    }
    if let Some((clean, start_no)) = strip_consecutive_read_prefixes(new) {
        if start_no.abs_diff(expected_start) <= 5 {
            return clean;
        }
    }
    new.to_string()
}

fn untouched_line_start_after(text: &str, span: &MatchedSpan, ceiling: usize) -> Option<usize> {
    let clean_line_break = span.end > 0
        && text.as_bytes()[span.end - 1] == b'\n'
        && (span.replacement.ends_with('\n')
            || (span.replacement.is_empty()
                && (span.start == 0 || text.as_bytes()[span.start - 1] == b'\n')));
    if clean_line_break {
        return (span.end <= ceiling).then_some(span.end);
    }
    if span.end >= ceiling {
        return None;
    }
    text[span.end..ceiling]
        .find('\n')
        .map(|rel| span.end + rel + 1)
}

fn untouched_gap_between(
    text: &str,
    prev: &MatchedSpan,
    next: &MatchedSpan,
) -> Option<(usize, usize)> {
    let u_start = untouched_line_start_after(text, prev, next.start)?;
    if u_start >= next.start {
        return None;
    }
    let u_end = text[u_start..next.start]
        .rfind('\n')
        .map(|rel| u_start + rel + 1)?;
    (u_start < u_end).then_some((u_start, u_end))
}

/// Lower one or more non-overlapping text replacements to minimal line-anchored
/// operations, keeping untouched intermediate lines out of the anchor set.
fn spans_to_anchored_ops(text: &str, matches: &[MatchedSpan]) -> Option<String> {
    if matches.is_empty() {
        return None;
    }
    let orig_total_lines = split_lines(text).len();

    // Split adjacent matches whenever at least one complete untouched line lies
    // between them. Coalesce excess tail groups if total groups exceed MAX_OPS_PER_CALL.
    #[derive(Clone, Copy)]
    struct GroupBounds {
        first_match: usize,
        last_match: usize,
        byte_start: usize,
        byte_end: usize,
    }

    let first_byte_start = text[..matches[0].start]
        .rfind('\n')
        .map_or(0, |idx| idx + 1);
    let last_m = matches.last().unwrap();
    let final_byte_end = untouched_line_start_after(text, last_m, text.len())
        .filter(|&pos| pos < text.len())
        .unwrap_or(text.len());

    let mut groups: Vec<GroupBounds> = Vec::new();
    let mut group_first = 0usize;
    let mut group_byte_start = first_byte_start;

    for i in 0..(matches.len() - 1) {
        if groups.len() + 1 < MAX_OPS_PER_CALL {
            if let Some((u_start, u_end)) =
                untouched_gap_between(text, &matches[i], &matches[i + 1])
            {
                groups.push(GroupBounds {
                    first_match: group_first,
                    last_match: i,
                    byte_start: group_byte_start,
                    byte_end: u_start,
                });
                group_first = i + 1;
                group_byte_start = u_end;
            }
        }
    }
    groups.push(GroupBounds {
        first_match: group_first,
        last_match: matches.len() - 1,
        byte_start: group_byte_start,
        byte_end: final_byte_end,
    });

    let mut all_ops = String::new();
    let mut counted_newlines = 0usize;
    let mut counted_up_to = 0usize;

    for group in groups {
        if group.byte_start > counted_up_to {
            counted_newlines += text[counted_up_to..group.byte_start]
                .bytes()
                .filter(|&b| b == b'\n')
                .count();
            counted_up_to = group.byte_start;
        }
        let line_offset = counted_newlines;
        let orig_slice = &text[group.byte_start..group.byte_end];
        let mut replaced_slice = String::with_capacity(orig_slice.len() + 32);
        let mut cursor = group.byte_start;
        for span in &matches[group.first_match..=group.last_match] {
            replaced_slice.push_str(&text[cursor..span.start]);
            replaced_slice.push_str(&span.replacement);
            cursor = span.end;
        }
        replaced_slice.push_str(&text[cursor..group.byte_end]);

        if let Some(op) = hunk_replace_op(
            &split_lines(orig_slice),
            &split_lines(&replaced_slice),
            line_offset,
            orig_total_lines,
        ) {
            all_ops.push_str(&op);
        }
    }

    (!all_ops.is_empty()).then_some(all_ops)
}

fn hunk_replace_op(
    old_lines: &[String],
    new_lines: &[String],
    line_offset: usize,
    orig_total_lines: usize,
) -> Option<String> {
    let prefix = old_lines
        .iter()
        .zip(new_lines)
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

    let mut ops = if prefix == old_end {
        if new_span.is_empty() {
            return None;
        }
        let global_gap = line_offset + prefix;
        if global_gap == 0 {
            "PUT <1:\n".to_string()
        } else if prefix > 0 || global_gap >= orig_total_lines {
            format!("PUT >{global_gap}:\n")
        } else {
            format!("PUT <{}:\n", global_gap + 1)
        }
    } else if new_span.is_empty() {
        let first = line_offset + prefix + 1;
        let last = line_offset + old_end;
        return Some(format!("CUT {first}.={last}\n"));
    } else {
        let first = line_offset + prefix + 1;
        let last = line_offset + old_end;
        format!("PUT {first}.={last}:\n")
    };
    for line in new_span {
        ops.push('+');
        ops.push_str(line);
        ops.push('\n');
    }
    Some(ops)
}
