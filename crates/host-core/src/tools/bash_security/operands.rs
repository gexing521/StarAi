//! Only exempt known literal filters. Unknown option syntax, pattern files,
//! input paths and redirections retain the ordinary path checks.
use super::command_basename;

/// A missing entry means literal text. Attached file options retain the
/// actual filename, not a prefix that would obscure its basename.
pub(super) fn path_operands(argv: &[String]) -> Vec<Option<&str>> {
    let mut paths: Vec<_> = argv.iter().map(|arg| Some(arg.as_str())).collect();
    let Some(head) = argv.first() else {
        return paths;
    };
    let base = command_basename(head);
    let jq = match base.as_str() {
        "echo" => {
            paths[1..].fill(None);
            return paths;
        }
        "jq" => true,
        "rg" | "grep" => false,
        _ => return paths,
    };
    let mut positional = None;
    let mut supplied = false;
    let mut i = 1;
    while i < argv.len() {
        let arg = argv[i].as_str();
        if arg == "--" {
            if positional.is_none() && i + 1 < argv.len() {
                positional = Some(i + 1);
            }
            break;
        }
        if !arg.starts_with('-') || arg == "-" {
            positional.get_or_insert(i);
            i += 1;
            continue;
        }
        if jq {
            match arg {
                "--raw-output" | "--compact-output" | "--exit-status" | "--slurp"
                | "--raw-input" | "--null-input" | "--sort-keys" | "--join-output" => {}
                "--arg" | "--argjson" | "--slurpfile" | "--rawfile" => i += 2,
                "--indent" | "-L" => i += 1,
                _ if arg[1..].chars().all(|c| "rceRsSnMCapj".contains(c)) => {}
                _ if arg.starts_with("-f") => {
                    paths[i] = Some(&arg[2..]);
                    return paths;
                }
                _ if arg.starts_with("--from-file=") => {
                    paths[i] = arg.strip_prefix("--from-file=");
                    return paths;
                }
                _ => return paths,
            }
        } else if let Some(long) = arg.strip_prefix("--") {
            match long {
                "regexp" | "file" => {
                    supplied = true;
                    i += 1;
                    if i < argv.len() && long == "regexp" {
                        paths[i] = None;
                    }
                }
                _ if long.starts_with("regexp=") => {
                    supplied = true;
                    paths[i] = None;
                }
                _ if long.starts_with("file=") => {
                    supplied = true;
                    paths[i] = long.strip_prefix("file=");
                }
                "line-number" | "ignore-case" | "fixed-strings" | "word-regexp"
                | "invert-match" | "count" | "files-with-matches" => {}
                "recursive" | "dereference-recursive" if base == "grep" => {}
                "hidden" | "no-ignore" | "smart-case" if base == "rg" => {}
                "glob" | "iglob" | "type" | "type-not" if base == "rg" => i += 1,
                _ => return paths,
            }
        } else {
            // Short options can be grouped; -e takes a pattern, -f a file.
            for (idx, flag) in arg.char_indices().skip(1) {
                match flag {
                    'e' | 'f' => {
                        supplied = true;
                        let attached = idx + 1 < arg.len();
                        if !attached {
                            i += 1;
                        }
                        if flag == 'e' && i < argv.len() {
                            paths[i] = None;
                        } else if attached {
                            paths[i] = Some(&arg[idx + 1..]);
                        }
                        break;
                    }
                    'A' | 'B' | 'C' | 'm' => {
                        if idx + 1 == arg.len() {
                            i += 1;
                        }
                        break;
                    }
                    'g' | 't' | 'T' if base == "rg" => {
                        if idx + 1 == arg.len() {
                            i += 1;
                        }
                        break;
                    }
                    'r' | 'R' | 'E' | 'G' | 'h' | 's' if base == "grep" => {}
                    'S' | 's' | 'U' | 'u' if base == "rg" => {}
                    'n' | 'i' | 'F' | 'w' | 'x' | 'H' | 'l' | 'c' | 'v' | 'q' | 'o' | 'P' => {}
                    _ => return paths,
                }
            }
        }
        i += 1;
    }
    if let Some(index) = positional.filter(|_| !supplied) {
        paths[index] = None;
    }
    paths
}
