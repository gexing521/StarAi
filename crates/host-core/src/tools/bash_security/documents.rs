//! A here-document starts after the command line, not after `<<word`.
//! Share delimiter handling between the lexer and the substitution scanner.
use super::{
    analyze_depth, blocked_starai_secrets, command_basename, dangerous, extract_backtick,
    extract_paren_group, merge_verdict, touches_sensitive_credential_path, touches_starai_secrets,
    unwrap_wrappers, ShellSafety, SimpleCommand,
};
use std::path::Path;

pub(super) struct Delimiter<'a> {
    marker: &'a str,
    strip_tabs: bool,
    pub(super) expand: bool,
}

impl<'a> Delimiter<'a> {
    pub(super) fn parse(input: &'a str, offset: usize) -> Option<(Self, usize)> {
        let rest = input.get(offset..)?.strip_prefix("<<")?;
        let strip_tabs = rest.starts_with('-');
        let word = rest
            .strip_prefix('-')
            .unwrap_or(rest)
            .trim_start_matches([' ', '\t']);
        let (marker, tail, expand) = match word.as_bytes().first()? {
            b'\'' | b'"' => {
                let (marker, tail) = word[1..].split_once(word.as_bytes()[0] as char)?;
                (marker, tail, false)
            }
            _ => {
                let bare = word.strip_prefix('\\').unwrap_or(word);
                let len = bare
                    .bytes()
                    .take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
                    .count();
                (&bare[..len], &bare[len..], bare == word)
            }
        };
        if marker.is_empty()
            || marker.contains(['\n', '\r'])
            || (!tail.is_empty()
                && !tail.starts_with([' ', '\t', '\n', '\r', ';', '>', '<', '|', '&', ')']))
        {
            return None;
        }
        Some((
            Self {
                marker,
                strip_tabs,
                expand,
            },
            input.len() - tail.len(),
        ))
    }

    pub(super) fn body(&self, input: &'a str, start: usize) -> Option<(&'a str, usize)> {
        let mut i = start;
        let mut continued = false;
        for line in input[start..].split_inclusive('\n') {
            let text = line.trim_end_matches(['\r', '\n']);
            let marker = if self.strip_tabs {
                text.trim_start_matches('\t')
            } else {
                text
            };
            if !continued && marker == self.marker {
                return Some((&input[start..i], i + line.len()));
            }
            continued =
                self.expand && text.bytes().rev().take_while(|&b| b == b'\\').count() % 2 == 1;
            i += line.len();
        }
        None
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Document {
    pub(super) body: String,
    pub(super) expand: bool,
}

/// In an expanding document quotes are data, not shell quote delimiters.
/// Only command substitutions and backticks introduce executable shell text.
fn expansions(body: &str, secrets_dir: Option<&Path>, depth: usize) -> ShellSafety {
    let bytes = body.as_bytes();
    let mut i = 0;
    let mut result = ShellSafety::Standard;
    while i < bytes.len() {
        let group = match bytes[i] {
            b'\\' => {
                i += 2;
                continue;
            }
            b'$' if bytes.get(i + 1) == Some(&b'(') => extract_paren_group(body, i + 1),
            b'`' => extract_backtick(body, i),
            _ => {
                i += 1;
                continue;
            }
        };
        let Some((script, next)) = group else {
            return merge_verdict(
                result,
                dangerous("INCOMPLETE_SHELL", "unfinished document substitution"),
            );
        };
        result = merge_verdict(result, analyze_depth(&script, secrets_dir, depth + 1));
        i = next;
    }
    result
}

pub(super) fn inspect(
    pipeline: &[SimpleCommand],
    secrets_dir: Option<&Path>,
    depth: usize,
) -> ShellSafety {
    // A copy through cat/tee is still data unless another command consumes it.
    // Walk backwards so even a chain of copies is classified in one pass.
    let mut consumer = None;
    let mut verdict = ShellSafety::Standard;
    for cmd in pipeline.iter().rev() {
        let name = unwrap_wrappers(&cmd.argv)
            .0
            .first()
            .map(|s| command_basename(s));
        if !matches!(name.as_deref(), Some("cat" | "tee")) {
            consumer = Some(name.unwrap_or_default());
        }
        for doc in &cmd.documents {
            if touches_starai_secrets(&doc.body, secrets_dir) {
                return blocked_starai_secrets();
            }
            if doc.expand {
                verdict = merge_verdict(verdict, expansions(&doc.body, secrets_dir, depth));
            }
            match consumer.as_deref() {
                None => {}
                Some("python" | "python3" | "node" | "nodejs") => {
                    // Foreign source is not shell syntax. Keep path inspection
                    // independent of its quoting and comment rules.
                    let words = doc
                        .body
                        .split(|c: char| c.is_whitespace() || "\"'`()[],;".contains(c));
                    if let Some(reason) = words.filter_map(touches_sensitive_credential_path).next()
                    {
                        verdict =
                            merge_verdict(verdict, dangerous("SENSITIVE_PATH_ACCESS", reason));
                    }
                }
                // Shell input and unknown consumers (including forwarded input)
                // still need the same recursive checks as an inline script.
                _ => {
                    verdict =
                        merge_verdict(verdict, analyze_depth(&doc.body, secrets_dir, depth + 1))
                }
            }
        }
    }
    verdict
}
