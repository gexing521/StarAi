export type LiteralPathSpan = { start: number; end: number; path: string; directory: boolean };

const FILE_EXT_RE = /\.[\p{L}\d]+$/u;
const CJK_STOP_PUNCT = /[，。！？；：）】》」』]/u;
const ASCII_TRAILING_PUNCT = /[,;:!?)}\].]$/;

function countChar(text: string, target: string): number {
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === target) count += 1;
  }
  return count;
}

function trimUnquotedLiteralPath(raw: string): string {
  // Stop before CJK sentence punctuation once a complete folder or file precedes
  // it, keeping punctuation inside names such as `src/图，表.ts`.
  for (let index = 0; index < raw.length; index += 1) {
    if (!CJK_STOP_PUNCT.test(raw[index])) continue;
    const prefix = raw.slice(0, index);
    if (/[\\/]$/.test(prefix) || FILE_EXT_RE.test(prefix)) {
      raw = prefix;
      break;
    }
  }
  let candidate = raw;
  while (candidate.length > 1 && ASCII_TRAILING_PUNCT.test(candidate)) {
    const last = candidate[candidate.length - 1];
    if (last === ")" && countChar(candidate, "(") >= countChar(candidate, ")")) break;
    if (last === "]" && countChar(candidate, "[") >= countChar(candidate, "]")) break;
    if (last === "}" && countChar(candidate, "{") >= countChar(candidate, "}")) break;
    candidate = candidate.slice(0, -1);
    if (/[\\/]$/.test(candidate) || FILE_EXT_RE.test(candidate)) {
      raw = candidate;
    }
  }
  return raw;
}

// Only explicit @ paths. A quote may still be open after a directory completion.
// Keep the query after the last separator editable, including during nested lookup.
export function literalPathSpans(value: string, caret: number | null): LiteralPathSpan[] {
  const spans: LiteralPathSpan[] = [];
  const tokens =
    /(^|[\s"'=\ue000-\uf8ff(\[{（【「『《,，;；:：、]|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])@(?:"([^"\r\n\ue000-\uf8ff]+)("?)|([^\s"'=\ue000-\uf8ff]+))/gu;
  for (let match = tokens.exec(value); match !== null; match = tokens.exec(value)) {
    const start = match.index + match[1].length;
    const quoted = match[2] !== undefined;
    const closed = Boolean(match[3]);
    let path = match[2] ?? match[4];
    if (!quoted) {
      const trimmed = trimUnquotedLiteralPath(path);
      if (trimmed.length < path.length) {
        path = trimmed;
        tokens.lastIndex = start + 1 + path.length;
      }
    }
    if (/^[a-z][\w+.-]*:\/\//i.test(path) || path.includes("@")) continue;
    const tokenEnd = start + 1 + Number(quoted) + path.length + Number(closed);
    const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    const active = caret !== null && caret > start && caret <= tokenEnd;
    if ((quoted && !closed) || (active && !closed && !FILE_EXT_RE.test(path))) {
      path = path.slice(0, separator + 1);
    }
    const directory = /[\\/]$/.test(path);
    if (!path || /^(?:[a-z]:)?[\\/]+$/i.test(path)) continue;
    if (!directory && separator === -1 && !FILE_EXT_RE.test(path)) continue;
    const end = start + 1 + Number(quoted) + path.length + Number(closed);
    if (caret !== null && caret > start && caret < end) continue;
    spans.push({ start, end, path, directory });
    // Bound DOM work for large programmatic drafts; the rest stays plain text.
    if (spans.length === 64) break;
  }
  return spans;
}
