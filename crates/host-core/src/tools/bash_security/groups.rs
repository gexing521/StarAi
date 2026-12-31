//! Find the end of a command substitution without interpreting here-document
//! bodies, comments or case pattern terminators as shell parentheses.
use super::documents::Delimiter;

#[derive(Clone, Copy, PartialEq)]
enum Case {
    AwaitIn,
    Pattern,
    Body,
}

fn boundary(b: u8) -> bool {
    b.is_ascii_whitespace() || b"()<>;&|".contains(&b)
}

/// Within `(( ... ))`, `<<` shifts bits rather than opening a document.
/// Both scanners skip quoted text and nested substitutions separately.
#[derive(Default)]
pub(super) struct Arithmetic(usize);

impl Arithmetic {
    pub(super) fn open(&mut self, tail: &[u8]) {
        if self.active() || tail.starts_with(b"((") {
            self.0 += 1;
        }
    }

    pub(super) fn close(&mut self) {
        self.0 = self.0.saturating_sub(1);
    }

    pub(super) fn active(&self) -> bool {
        self.0 > 0
    }
}

pub(super) fn extract_paren_group(input: &str, open: usize) -> Option<(String, usize)> {
    let next = group_end(input, open, 0)?;
    // Retain both arithmetic delimiters for the recursive lexer.
    let text = if input[open..].starts_with("((") {
        &input[open..next]
    } else {
        &input[open + 1..next - 1]
    };
    Some((text.to_owned(), next))
}

fn group_end(input: &str, open: usize, nesting: usize) -> Option<usize> {
    // Bound the scanner itself, before recursive policy inspection runs.
    if nesting > 8 {
        return None;
    }
    let bytes = input.as_bytes();
    let mut arithmetic = Arithmetic::default();
    arithmetic.open(&bytes[open..]);
    let mut i = open + 1;
    let mut depth = 1;
    let mut quote = None;
    let mut command_start = true;
    let mut word_start = true;
    let mut cases = Vec::new();
    let mut documents: Vec<Delimiter<'_>> = Vec::new();
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\\' && quote != Some(b'\'') {
            i += 2;
            word_start = false;
            command_start = false;
            continue;
        }
        // A nested substitution has its own quotes, comments and documents,
        // even inside double quotes belonging to its parent.
        if b == b'$' && bytes.get(i + 1) == Some(&b'(') && matches!(quote, None | Some(b'"')) {
            i = group_end(input, i + 1, nesting + 1)?;
            word_start = false;
            command_start = false;
            continue;
        }
        if let Some(end) = quote {
            if b == end {
                quote = None;
            }
            i += 1;
            continue;
        }
        if matches!(b, b'\'' | b'"' | b'`') {
            quote = Some(b);
            word_start = false;
            command_start = false;
            i += 1;
            continue;
        }
        if word_start && b == b'#' {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if b == b'\n' {
            i += 1;
            for doc in documents.drain(..) {
                i = doc.body(input, i)?.1;
            }
            word_start = true;
            command_start = true;
            continue;
        }
        if b == b'<' && bytes[i..].starts_with(b"<<<") {
            i += 3;
            word_start = true;
            continue;
        }
        if b == b'<' && !arithmetic.active() {
            if let Some((doc, next)) = Delimiter::parse(input, i) {
                documents.push(doc);
                i = next;
                word_start = false;
                continue;
            }
        }
        if word_start && b.is_ascii_alphabetic() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                i += 1;
            }
            if i == bytes.len() || boundary(bytes[i]) {
                match &input[start..i] {
                    "case" if command_start => cases.push((depth, Case::AwaitIn)),
                    "in" if cases.last() == Some(&(depth, Case::AwaitIn)) => {
                        *cases.last_mut()? = (depth, Case::Pattern);
                    }
                    "esac" if command_start && cases.last().is_some_and(|(d, _)| *d == depth) => {
                        cases.pop();
                    }
                    _ => {}
                }
            }
            word_start = false;
            command_start = false;
            continue;
        }
        if b == b';'
            && bytes.get(i + 1) == Some(&b';')
            && cases.last() == Some(&(depth, Case::Body))
        {
            *cases.last_mut()? = (depth, Case::Pattern);
        }
        if b == b'(' {
            // A case arm may spell its opening parenthesis explicitly.
            if cases.last() != Some(&(depth, Case::Pattern)) || !word_start {
                arithmetic.open(&bytes[i..]);
                depth += 1;
            }
        } else if b == b')' {
            if cases.last() == Some(&(depth, Case::Pattern)) {
                *cases.last_mut()? = (depth, Case::Body);
            } else {
                arithmetic.close();
                depth -= 1;
                if depth == 0 {
                    return Some(i + 1);
                }
            }
        }
        word_start = boundary(b);
        if !b.is_ascii_whitespace() {
            command_start = matches!(b, b'(' | b')' | b';' | b'|' | b'&');
        }
        i += 1;
    }
    None
}
