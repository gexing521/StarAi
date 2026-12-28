//! Conservative command inspection for Bash. A normal classification never
//! grants consent: the session's ordinary permission policy still applies.

use std::path::Path;

use crate::permissions::PermissionDecision;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BashPermissionOutcome {
    Decision(PermissionDecision),
    Prompt { reason: String },
}

/// Refine a host `Bash` permission decision using the AST security verdict.
pub fn refine_bash_decision(
    base: Option<PermissionDecision>,
    verdict: &ShellSafety,
    mode: &str,
    permission_mode: &str,
) -> BashPermissionOutcome {
    match verdict {
        ShellSafety::Blocked { .. } => BashPermissionOutcome::Decision(PermissionDecision::Deny),
        ShellSafety::Dangerous { rule, reason } => {
            if crate::sessions::is_contract_mode(mode) {
                return BashPermissionOutcome::Decision(PermissionDecision::Deny);
            }
            if permission_mode != "auto" {
                return BashPermissionOutcome::Prompt {
                    reason: format!("Dangerous shell command [{rule}]: {reason}"),
                };
            }
            match base {
                Some(d) => BashPermissionOutcome::Decision(d),
                None => BashPermissionOutcome::Prompt {
                    reason: format!("Dangerous shell command [{rule}]: {reason}"),
                },
            }
        }
        // Classification alone never grants shell consent, even in accept-edits.
        ShellSafety::Standard => match base {
            Some(d) => BashPermissionOutcome::Decision(d),
            None => BashPermissionOutcome::Prompt {
                reason: "Runs a shell command in your workspace".into(),
            },
        },
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShellSafety {
    /// Normal developer/mutating command governed by ordinary permission mode.
    Standard,
    /// Destructive, exfiltrating, privilege-escalating, or sensitive-path
    /// command requiring explicit user confirmation (denied in Plan mode and
    /// never auto-granted via coarse `allow-session`).
    Dangerous { rule: &'static str, reason: String },
    /// Hard-blocked access to StarAI's own secret store (`.machine-key` or
    /// `<data_dir>/secrets`). Refused even in `auto` permission mode.
    Blocked { rule: &'static str, reason: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Token {
    Word(String),
    Pipe,
    AndIf,
    OrIf,
    Semi,
    Amp,
    Newline,
    LParen,
    RParen,
    OutRedirect,
    InRedirect,
}

#[derive(Debug, Default)]
struct LexResult {
    tokens: Vec<Token>,
    embedded_commands: Vec<String>,
    unclosed_quote: bool,
    has_ansi_escape: bool,
}

fn lex_shell(input: &str) -> LexResult {
    let mut out = LexResult::default();
    let bytes = input.as_bytes();
    let len = bytes.len();
    let mut i = 0;

    while i < len {
        let b = bytes[i];
        if b == b' ' || b == b'\t' || b == b'\r' {
            i += 1;
            continue;
        }
        if b == b'#' {
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if b == b'\n' {
            out.tokens.push(Token::Newline);
            i += 1;
            continue;
        }
        if b == b';' {
            out.tokens.push(Token::Semi);
            i += 1;
            continue;
        }
        if b == b'(' {
            out.tokens.push(Token::LParen);
            i += 1;
            continue;
        }
        if b == b')' {
            out.tokens.push(Token::RParen);
            i += 1;
            continue;
        }
        if b == b'|' {
            if i + 1 < len && bytes[i + 1] == b'|' {
                out.tokens.push(Token::OrIf);
                i += 2;
            } else {
                out.tokens.push(Token::Pipe);
                i += 1;
            }
            continue;
        }
        if b == b'&' {
            if i + 1 < len && bytes[i + 1] == b'&' {
                out.tokens.push(Token::AndIf);
                i += 2;
            } else if i + 1 < len && bytes[i + 1] == b'>' {
                out.tokens.push(Token::OutRedirect);
                i += 2;
                if i < len && bytes[i] == b'>' {
                    i += 1;
                }
            } else {
                out.tokens.push(Token::Amp);
                i += 1;
            }
            continue;
        }
        if b == b'>' {
            if i + 1 < len && bytes[i + 1] == b'(' {
                if let Some((inner, next)) = extract_paren_group(input, i + 1) {
                    out.embedded_commands.push(inner);
                    i = next;
                    continue;
                }
                out.unclosed_quote = true;
                break;
            }
            out.tokens.push(Token::OutRedirect);
            i += 1;
            if i < len && (bytes[i] == b'>' || bytes[i] == b'|' || bytes[i] == b'&') {
                i += 1;
            }
            continue;
        }
        if b == b'<' {
            if i + 1 < len && bytes[i + 1] == b'(' {
                if let Some((inner, next)) = extract_paren_group(input, i + 1) {
                    out.embedded_commands.push(inner);
                    i = next;
                    continue;
                }
                out.unclosed_quote = true;
                break;
            }
            if let Some(end) = literal_document_end(input, i) {
                i = end;
                continue;
            }
            if i + 1 < len && bytes[i + 1] == b'>' {
                out.tokens.push(Token::OutRedirect);
                i += 2;
                continue;
            }
            out.tokens.push(Token::InRedirect);
            i += 1;
            while i < len && bytes[i] == b'<' {
                i += 1;
            }
            continue;
        }

        // Numeric fd redirections like `2>`, `1>>`, `2>&1`.
        if b.is_ascii_digit() {
            let mut j = i;
            while j < len && bytes[j].is_ascii_digit() {
                j += 1;
            }
            if j < len && bytes[j] == b'>' {
                // `2>&1` merges stderr to stdout (not a file write).
                if j + 2 < len && bytes[j + 1] == b'&' && bytes[j + 2].is_ascii_digit() {
                    i = j + 3;
                    continue;
                }
                out.tokens.push(Token::OutRedirect);
                i = j + 1;
                if i < len && (bytes[i] == b'>' || bytes[i] == b'|') {
                    i += 1;
                }
                continue;
            }
        }

        // Read a shell word, handling quotes, escapes, and nested command substitutions.
        let mut word = String::new();
        let start = i;
        while i < len {
            let ch = bytes[i];
            if matches!(
                ch,
                b' ' | b'\t' | b'\r' | b'\n' | b';' | b'|' | b'&' | b'<' | b'>' | b'(' | b')'
            ) {
                break;
            }
            if ch == b'\\' && i + 1 < len {
                let next_ch = input[i + 1..].chars().next().unwrap();
                if word.as_bytes().get(1) == Some(&b':') && word.as_bytes()[0].is_ascii_alphabetic()
                {
                    word.push('\\');
                }
                word.push(next_ch);
                i += 1 + next_ch.len_utf8();
                continue;
            }
            if ch == b'\'' {
                i += 1;
                let start = i;
                while i < len && bytes[i] != b'\'' {
                    i += 1;
                }
                if i >= len {
                    out.unclosed_quote = true;
                    word.push_str(&input[start..len]);
                    break;
                }
                word.push_str(&input[start..i]);
                i += 1;
                continue;
            }
            if ch == b'$' && i + 1 < len && bytes[i + 1] == b'\'' {
                i += 2;
                while i < len && bytes[i] != b'\'' {
                    if bytes[i] == b'\\' && i + 1 < len {
                        if matches!(bytes[i + 1], b'x' | b'u' | b'U' | b'0'..=b'7') {
                            out.has_ansi_escape = true;
                        }
                        let next_ch = input[i + 1..].chars().next().unwrap();
                        word.push('\\');
                        word.push(next_ch);
                        i += 1 + next_ch.len_utf8();
                    } else {
                        let c = input[i..].chars().next().unwrap();
                        word.push(c);
                        i += c.len_utf8();
                    }
                }
                if i >= len {
                    out.unclosed_quote = true;
                    break;
                }
                i += 1;
                continue;
            }
            if ch == b'"' {
                i += 1;
                while i < len && bytes[i] != b'"' {
                    if bytes[i] == b'\\' && i + 1 < len {
                        let next_ch = input[i + 1..].chars().next().unwrap();
                        if !matches!(next_ch, '$' | '`' | '"' | '\\' | '\n') {
                            word.push('\\');
                        }
                        word.push(next_ch);
                        i += 1 + next_ch.len_utf8();
                    } else if bytes[i] == b'$' && i + 1 < len && bytes[i + 1] == b'(' {
                        if let Some((inner, next)) = extract_paren_group(input, i + 1) {
                            out.embedded_commands.push(inner);
                            word.push_str("$()");
                            i = next;
                        } else {
                            out.unclosed_quote = true;
                            i = len;
                            break;
                        }
                    } else if bytes[i] == b'`' {
                        if let Some((inner, next)) = extract_backtick(input, i) {
                            out.embedded_commands.push(inner);
                            word.push_str("``");
                            i = next;
                        } else {
                            out.unclosed_quote = true;
                            i = len;
                            break;
                        }
                    } else {
                        let c = input[i..].chars().next().unwrap();
                        word.push(c);
                        i += c.len_utf8();
                    }
                }
                if i >= len {
                    out.unclosed_quote = true;
                    break;
                }
                i += 1;
                continue;
            }
            if ch == b'$' && i + 1 < len && bytes[i + 1] == b'(' {
                if let Some((inner, next)) = extract_paren_group(input, i + 1) {
                    out.embedded_commands.push(inner);
                    word.push_str("$()");
                    i = next;
                    continue;
                }
                out.unclosed_quote = true;
                i = len;
                break;
            }
            if ch == b'`' {
                if let Some((inner, next)) = extract_backtick(input, i) {
                    out.embedded_commands.push(inner);
                    word.push_str("``");
                    i = next;
                    continue;
                }
                out.unclosed_quote = true;
                i = len;
                break;
            }
            let c = input[i..].chars().next().unwrap();
            word.push(c);
            i += c.len_utf8();
        }
        if i > start {
            out.tokens.push(Token::Word(word));
        }
    }

    out
}

/// Recognize only a plain cat with one literal stdin document. Other consumers
/// may execute their input, so leave those bodies available for inspection.
fn literal_document_end(input: &str, offset: usize) -> Option<usize> {
    let rest = input.get(offset..)?.strip_prefix("<<")?;
    let (head, body) = rest.split_once('\n')?;
    let prefix = input[..offset].rsplit(['\n', ';', '(']).next()?.trim();
    if prefix != "cat" {
        return None;
    }
    let trim_tabs = head.starts_with('-');
    let raw = head.strip_prefix('-').unwrap_or(head).trim();
    let quoted = raw
        .strip_prefix('\'')
        .and_then(|s| s.strip_suffix('\''))
        .or_else(|| raw.strip_prefix('"').and_then(|s| s.strip_suffix('"')));
    let delimiter = quoted.unwrap_or(raw);
    if delimiter.is_empty()
        || !delimiter
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return None;
    }
    let mut index = input.len() - body.len();
    for line in body.split_inclusive('\n') {
        let text = line.trim_end_matches(['\r', '\n']);
        let marker = if trim_tabs {
            text.trim_start_matches('\t')
        } else {
            text
        };
        if marker == delimiter {
            return Some(index + text.len());
        }
        if quoted.is_none() && line.contains(['$', '`', '\\']) {
            return None;
        }
        index += line.len();
    }
    None
}

fn extract_paren_group(input: &str, open_idx: usize) -> Option<(String, usize)> {
    let bytes = input.as_bytes();
    let mut depth = 0usize;
    let mut i = open_idx;
    let mut in_single = false;
    let mut in_double = false;
    while i < bytes.len() {
        let b = bytes[i];
        if !in_single && b == b'\\' && i + 1 < bytes.len() {
            i += 2;
            continue;
        }
        if !in_double && b == b'\'' {
            in_single = !in_single;
            i += 1;
            continue;
        }
        if !in_single && b == b'"' {
            in_double = !in_double;
            i += 1;
            continue;
        }
        if !in_single && !in_double {
            if b == b'<' {
                if let Some(end) = literal_document_end(input, i) {
                    i = end;
                    continue;
                }
            }
            if b == b'(' {
                depth += 1;
            } else if b == b')' {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some((input[open_idx + 1..i].to_string(), i + 1));
                }
            }
        }
        i += 1;
    }
    None
}

fn extract_backtick(input: &str, open_idx: usize) -> Option<(String, usize)> {
    let bytes = input.as_bytes();
    let mut i = open_idx + 1;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            i += 2;
            continue;
        }
        if bytes[i] == b'`' {
            return Some((input[open_idx + 1..i].to_string(), i + 1));
        }
        i += 1;
    }
    None
}

#[derive(Debug, Clone)]
struct SimpleCommand {
    env_vars: Vec<(String, String)>,
    argv: Vec<String>,
    redirect_targets: Vec<String>,
}

fn parse_pipelines(tokens: &[Token]) -> Vec<Vec<SimpleCommand>> {
    let mut pipelines: Vec<Vec<SimpleCommand>> = Vec::new();
    let mut current_pipeline: Vec<SimpleCommand> = Vec::new();
    let mut current = SimpleCommand {
        env_vars: Vec::new(),
        argv: Vec::new(),
        redirect_targets: Vec::new(),
    };
    let mut expect_redirect_target = false;

    let finish_cmd = |cmd: &mut SimpleCommand, pipeline: &mut Vec<SimpleCommand>| {
        if !cmd.argv.is_empty() || !cmd.env_vars.is_empty() || !cmd.redirect_targets.is_empty() {
            pipeline.push(cmd.clone());
        }
        *cmd = SimpleCommand {
            env_vars: Vec::new(),
            argv: Vec::new(),
            redirect_targets: Vec::new(),
        };
    };

    for tok in tokens {
        match tok {
            Token::Word(text) => {
                if expect_redirect_target {
                    current.redirect_targets.push(text.clone());
                    expect_redirect_target = false;
                } else if current.argv.is_empty() && is_env_assignment(text) {
                    if let Some((k, v)) = text.split_once('=') {
                        current.env_vars.push((k.to_string(), v.to_string()));
                    }
                } else {
                    current.argv.push(text.clone());
                }
            }
            Token::OutRedirect | Token::InRedirect => {
                expect_redirect_target = true;
            }
            Token::Pipe => {
                expect_redirect_target = false;
                finish_cmd(&mut current, &mut current_pipeline);
            }
            Token::Amp => {
                expect_redirect_target = false;
                finish_cmd(&mut current, &mut current_pipeline);
                if !current_pipeline.is_empty() {
                    pipelines.push(std::mem::take(&mut current_pipeline));
                }
            }
            Token::AndIf | Token::OrIf | Token::Semi | Token::Newline | Token::LParen | Token::RParen => {
                expect_redirect_target = false;
                finish_cmd(&mut current, &mut current_pipeline);
                if !current_pipeline.is_empty() {
                    pipelines.push(std::mem::take(&mut current_pipeline));
                }
            }
        }
    }
    finish_cmd(&mut current, &mut current_pipeline);
    if !current_pipeline.is_empty() {
        pipelines.push(current_pipeline);
    }
    pipelines
}

fn split_env_assignment(word: &str) -> Option<(&str, &str)> {
    let (key, val) = word.split_once('=')?;
    let valid = !key.is_empty()
        && key
            .bytes()
            .enumerate()
            .all(|(idx, b)| b == b'_' || b.is_ascii_alphabetic() || (idx > 0 && b.is_ascii_digit()));
    valid.then_some((key, val))
}

fn is_env_assignment(word: &str) -> bool {
    split_env_assignment(word).is_some()
}

fn command_basename(arg: &str) -> String {
    let lower = arg.rsplit(['/', '\\']).next().unwrap_or(arg).to_ascii_lowercase();
    lower.strip_suffix(".exe").unwrap_or(&lower).to_string()
}

fn touches_starai_secrets(arg: &str, secrets_dir: Option<&Path>) -> bool {
    let norm = arg.replace('\\', "/").to_ascii_lowercase();
    if norm.contains(".machine-key") {
        return true;
    }
    if let Some(dir) = secrets_dir {
        let dir_norm = dir.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
        if !dir_norm.is_empty() && norm.contains(&dir_norm) {
            return true;
        }
    }
    false
}

fn touches_sensitive_credential_path(arg: &str) -> Option<&'static str> {
    let norm = arg.replace('\\', "/");
    let lower = norm.to_ascii_lowercase();
    let base = lower.rsplit('/').next().unwrap_or(&lower);
    if base == ".env"
        || (base.starts_with(".env.")
            && !matches!(base, ".env.example" | ".env.sample" | ".env.template"))
    {
        return Some("reads or modifies a .env secret file");
    }
    if lower.contains("/.ssh/")
        || lower.starts_with("~/.ssh")
        || matches!(base, "id_rsa" | "id_ed25519" | "id_ecdsa" | "id_dsa")
    {
        return Some("accesses SSH private key directory");
    }
    if lower.contains("/.aws/credentials")
        || lower.contains("/.kube/config")
        || base == "credentials.json"
        || base.ends_with(".pem")
        || base.ends_with(".key")
        || base.ends_with(".p12")
        || base.ends_with(".pfx")
    {
        return Some("accesses private credential or key material");
    }
    None
}

fn unwrap_wrappers(argv: &[String]) -> (&[String], Option<&'static str>) {
    let mut slice = argv;
    while !slice.is_empty() {
        let base = command_basename(&slice[0]);
        match base.as_str() {
            "sudo" | "su" | "doas" => return (slice, Some("PRIVILEGE_ESCALATION")),
            "command" | "builtin" | "nohup" | "time" => {
                slice = &slice[1..];
                while slice.first().is_some_and(|a| a.starts_with('-')) {
                    slice = &slice[1..];
                }
            }
            "env" => {
                let mut next = &slice[1..];
                while let Some(arg) = next.first() {
                    if arg == "-u" && next.len() > 1 {
                        next = &next[2..];
                    } else if arg.starts_with('-') {
                        next = &next[1..];
                    } else if let Some((k, _)) = split_env_assignment(arg) {
                        if matches!(k, "IFS" | "LD_PRELOAD" | "DYLD_INSERT_LIBRARIES") {
                            return (slice, Some("DANGEROUS_ENV_OVERRIDE"));
                        }
                        next = &next[1..];
                    } else {
                        break;
                    }
                }
                if next.is_empty() {
                    // Bare `env` (or `env FOO=bar` without a subcommand) prints the environment.
                    break;
                }
                slice = next;
            }
            "nice" | "timeout" | "stdbuf" => {
                slice = &slice[1..];
                while let Some(arg) = slice.first() {
                    if arg.starts_with('-') {
                        slice = &slice[1..];
                    } else if base == "timeout"
                        && arg.chars().all(|c| c.is_ascii_digit() || matches!(c, '.' | 's' | 'm' | 'h' | 'd'))
                    {
                        slice = &slice[1..];
                        break;
                    } else {
                        break;
                    }
                }
            }
            _ => break,
        }
    }
    (slice, None)
}

fn is_dangerous_rm(args: &[String]) -> bool {
    let mut recursive = false;
    let mut targets: Vec<&str> = Vec::new();
    let mut after_dd = false;
    for arg in args {
        if !after_dd && arg == "--" {
            after_dd = true;
            continue;
        }
        if !after_dd && arg.starts_with('-') {
            if arg == "--recursive" || (arg.starts_with('-') && !arg.starts_with("--") && (arg.contains('r') || arg.contains('R'))) {
                recursive = true;
            }
            continue;
        }
        targets.push(arg.as_str());
    }
    if !recursive {
        return false;
    }
    targets.iter().any(|t| {
        let trimmed = t.trim_end_matches('/');
        trimmed.is_empty()
            || matches!(trimmed, "~/*" | "$HOME/*" | "${HOME}/*")
            || matches!(
                trimmed,
                "/" | "~" | "$HOME" | "${HOME}" | "." | ".." | "*" | "/*" | "/etc" | "/usr" | "/bin" | "/sbin" | "/System" | "/Users" | "/var" | "/home"
            )
            || trimmed.starts_with("../")
            || trimmed.starts_with("/etc/")
            || trimmed.starts_with("/usr/")
            || trimmed.starts_with("/System/")
    })
}

fn is_dangerous_git(args: &[String]) -> Option<(&'static str, &'static str)> {
    // Skip global git flags like `-C <path>`, `-c k=v`, `--no-pager`.
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        if matches!(a, "-C" | "-c" | "--git-dir" | "--work-tree") {
            i += 2;
        } else if a.starts_with('-') {
            i += 1;
        } else {
            break;
        }
    }
    let sub = args.get(i)?.as_str();
    let rest = &args[i + 1..];
    match sub {
        "push" => {
            let has_force = rest.iter().any(|a| {
                a == "--force"
                    || a == "-f"
                    || (a.starts_with('-') && !a.starts_with("--") && a.contains('f'))
            });
            let has_lease = rest.iter().any(|a| a.starts_with("--force-with-lease"));
            if has_force && !has_lease {
                return Some(("DESTRUCTIVE_GIT", "force-pushes git history without --force-with-lease"));
            }
        }
        "reset" if rest.iter().any(|a| a == "--hard") => {
            return Some(("DESTRUCTIVE_GIT", "hard-resets working tree and discards uncommitted changes"));
        }
        "clean" if rest.iter().any(|a| a.starts_with('-') && a.contains('f')) => {
            return Some(("DESTRUCTIVE_GIT", "force-deletes untracked files with git clean"));
        }
        "checkout" if rest.iter().any(|a| a == "--") && rest.iter().any(|a| a == "." || a == "/") => {
            return Some(("DESTRUCTIVE_GIT", "discards working tree modifications with git checkout -- ."));
        }
        "branch" if rest.iter().any(|a| a == "-D") => {
            return Some(("DESTRUCTIVE_GIT", "force-deletes a git branch (-D)"));
        }
        _ => {}
    }
    None
}

fn is_exfiltrating_network_cmd(base: &str, args: &[String]) -> bool {
    match base {
        "curl" => args.iter().any(|a| {
            a.starts_with("-d@")
                || a.starts_with("--data@")
                || a.starts_with("--data-binary=@")
                || a.starts_with("--data-raw=@")
                || a.starts_with("-T")
                || a == "--upload-file"
                || (a.starts_with("-F") && a.contains("=@"))
        }) || args.windows(2).any(|w| {
            matches!(w[0].as_str(), "-d" | "--data" | "--data-binary" | "--data-urlencode" | "-F" | "--form")
                && (w[1].starts_with('@') || w[1].contains("=@"))
        }),
        "wget" => args.iter().any(|a| a.starts_with("--post-file")),
        _ => false,
    }
}

/// Exclude only unambiguous literal positions, never file operands, options,
/// redirection targets, or the protected application store.
fn literal_argument(argv: &[String], index: usize) -> bool {
    let Some(head) = argv.first() else {
        return false;
    };
    match head.as_str() {
        "echo" => index > 0,
        "jq" | "rg" | "grep" => index == 1 && !argv[index].starts_with('-'),
        _ => false,
    }
}

fn inline_shell_script(args: &[String]) -> Option<&str> {
    for (i, arg) in args.iter().enumerate() {
        if arg == "--" || arg == "-" || !arg.starts_with('-') {
            break;
        }
        if !arg.starts_with("--") && arg.contains('c') {
            let tail = &args[i + 1..];
            let index = usize::from(tail.first().is_some_and(|a| a == "--"));
            return tail.get(index).map(String::as_str);
        }
    }
    None
}

fn merge_verdict(current: ShellSafety, next: ShellSafety) -> ShellSafety {
    match (&current, &next) {
        (ShellSafety::Blocked { .. }, _) => current,
        (_, ShellSafety::Blocked { .. }) => next,
        (ShellSafety::Dangerous { .. }, _) => current,
        (_, ShellSafety::Dangerous { .. }) => next,
        (ShellSafety::Standard, ShellSafety::Standard) => current,
    }
}

/// Analyze a shell command using a recursive-descent AST lexer/parser and
/// security rule suite.
pub fn analyze_shell_command(command: &str, secrets_dir: Option<&Path>) -> ShellSafety {
    analyze_depth(command, secrets_dir, 0)
}

fn analyze_depth(command: &str, secrets_dir: Option<&Path>, depth: usize) -> ShellSafety {
    if depth > 4 {
        return ShellSafety::Dangerous {
            rule: "EXCESSIVE_NESTING",
            reason: "deeply nested shell evaluation cannot be verified safely".into(),
        };
    }
    let trimmed = command.trim();
    let lexed = lex_shell(trimmed);
    let mut verdict = ShellSafety::Standard;
    // Inspect the original native spelling as well as parsed shell words.
    if trimmed.contains('\\') && touches_starai_secrets(trimmed, secrets_dir) {
        return blocked_starai_secrets();
    }
    if lexed.unclosed_quote {
        verdict = dangerous(
            "INCOMPLETE_SHELL",
            "could not verify shell quoting or substitution",
        );
    }

    if lexed.has_ansi_escape {
        verdict = merge_verdict(verdict, dangerous("SHELL_OBFUSCATION", "uses ANSI-C hex/octal escapes that can obfuscate commands"));
    }

    // Recursively analyze command substitutions `$(...)`, backticks, and `<(...)`.
    for embedded in &lexed.embedded_commands {
        verdict = merge_verdict(verdict, analyze_depth(embedded, secrets_dir, depth + 1));
        if matches!(verdict, ShellSafety::Blocked { .. }) {
            return verdict;
        }
    }

    let pipelines = parse_pipelines(&lexed.tokens);
    if pipelines.is_empty() {
        return verdict;
    }

    for pipeline in &pipelines {
        // Detect `curl/wget/base64 ... | sh/bash/zsh/python/node` RCE patterns.
        if pipeline.len() >= 2 {
            let bases: Vec<String> = pipeline
                .iter()
                .filter_map(|cmd| unwrap_wrappers(&cmd.argv).0.first().map(|a| command_basename(a)))
                .collect();
            let has_downloader_or_decoder = bases
                .iter()
                .take(bases.len().saturating_sub(1))
                .any(|b| matches!(b.as_str(), "curl" | "wget" | "base64"));
            let pipes_into_interpreter = bases.iter().skip(1).any(|b| {
                matches!(
                    b.as_str(),
                    "sh" | "bash" | "zsh" | "dash" | "ksh" | "python" | "python3" | "node" | "perl" | "ruby" | "eval"
                )
            });
            if has_downloader_or_decoder && pipes_into_interpreter {
                verdict = merge_verdict(verdict, dangerous("PIPE_TO_SHELL", "pipes downloaded or decoded content directly into an interpreter"));
            }
        }

        for cmd in pipeline {
            // Check environment variable injection tricks (`IFS=`, `LD_PRELOAD=`, `DYLD_INSERT_LIBRARIES=`).
            for (k, v) in &cmd.env_vars {
                if matches!(k.as_str(), "IFS" | "LD_PRELOAD" | "DYLD_INSERT_LIBRARIES") {
                    verdict = merge_verdict(verdict, dangerous("DANGEROUS_ENV_OVERRIDE", format!("overrides security-sensitive environment variable {k}")));
                }
                if touches_starai_secrets(v, secrets_dir) {
                    return blocked_starai_secrets();
                }
            }

            // Check every argument and redirection target for secret-store or credential touches.
            for (index, arg) in cmd
                .argv
                .iter()
                .chain(cmd.redirect_targets.iter())
                .enumerate()
            {
                if touches_starai_secrets(arg, secrets_dir) {
                    return blocked_starai_secrets();
                }
                if index < cmd.argv.len() && literal_argument(&cmd.argv, index) {
                    continue;
                }
                if let Some(reason) = touches_sensitive_credential_path(arg) {
                    verdict = merge_verdict(verdict, dangerous("SENSITIVE_PATH_ACCESS", format!("{reason} ({arg})")));
                }
            }

            let (unwrapped, wrapper_danger) = unwrap_wrappers(&cmd.argv);
            if let Some(rule) = wrapper_danger {
                let reason = if rule == "DANGEROUS_ENV_OVERRIDE" {
                    "overrides security-sensitive environment variable via env".into()
                } else {
                    format!("invokes privilege escalation via {}", unwrapped[0])
                };
                verdict = merge_verdict(verdict, dangerous(rule, reason));
                continue;
            }
            let Some(head) = unwrapped.first() else {
                continue;
            };
            let base = command_basename(head);
            let args = &unwrapped[1..];

            // Recurse into inline `sh -c "..."`, `bash -lc "..."`, `zsh -c "..."`, `eval ...`.
            if matches!(base.as_str(), "sh" | "bash" | "zsh" | "dash") {
                if let Some(script) = inline_shell_script(args) {
                    verdict = merge_verdict(verdict, analyze_depth(script, secrets_dir, depth + 1));
                    if matches!(verdict, ShellSafety::Blocked { .. }) {
                        return verdict;
                    }
                }
                continue;
            }
            if base == "eval" {
                verdict = merge_verdict(verdict, dangerous("DYNAMIC_EVAL", "uses dynamic shell eval"));
                continue;
            }
            if base == "rm" && is_dangerous_rm(args) {
                verdict = merge_verdict(verdict, dangerous("CATASTROPHIC_DELETE", "recursive deletion targeting root, home, parent, or system path"));
                continue;
            }
            if base == "git" {
                if let Some((rule, reason)) = is_dangerous_git(args) {
                    verdict = merge_verdict(verdict, dangerous(rule, reason));
                    continue;
                }
            }
            if is_exfiltrating_network_cmd(&base, args) {
                verdict = merge_verdict(verdict, dangerous("DATA_EXFILTRATION", format!("{base} uploads local file content to a remote host")));
                continue;
            }
            if matches!(base.as_str(), "mkfs" | "fdisk" | "parted" | "shutdown" | "reboot" | "halt" | "poweroff")
                || (base == "dd" && args.iter().any(|a| a.starts_with("of=/dev/")))
                || (base == "diskutil" && args.first().is_some_and(|a| a.to_ascii_lowercase().starts_with("erase")))
                || (base == "chmod"
                    && args.iter().any(|a| a == "777" || a == "a+rwx")
                    && args.iter().any(|a| a == "/" || a == "/etc" || a == "/usr"))
            {
                verdict = merge_verdict(verdict, dangerous("SYSTEM_DESTRUCTIVE", format!("runs destructive system administration command `{base}`")));
                continue;
            }
        }
    }

    verdict
}

fn dangerous(rule: &'static str, reason: impl Into<String>) -> ShellSafety {
    ShellSafety::Dangerous { rule, reason: reason.into() }
}

fn blocked_starai_secrets() -> ShellSafety {
    ShellSafety::Blocked {
        rule: "STARAI_SECRETS_ACCESS",
        reason: "access to StarAI local secret storage is forbidden".into(),
    }
}

#[cfg(test)]
#[path = "bash_security_tests.rs"]
mod tests;
