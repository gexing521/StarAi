export type LiteralPathSpan = { start: number; end: number; path: string; directory: boolean };

// Only explicit @ paths. A quote may still be open after a directory completion.
// Keep the query after the last separator editable, including during nested lookup.
export function literalPathSpans(value: string, caret: number | null): LiteralPathSpan[] {
  const spans: LiteralPathSpan[] = [];
  const tokens = /(^|[\s"'=])@(?:"([^"\r\n\ue000-\uf8ff]+)("?)|([^\s"'=\ue000-\uf8ff]+))/gu;
  for (const match of value.matchAll(tokens)) {
    const start = match.index + match[1].length;
    const quoted = match[2] !== undefined;
    const closed = Boolean(match[3]);
    let path = match[2] ?? match[4];
    if (/^[a-z][\w+.-]*:\/\//i.test(path) || path.includes("@")) continue;
    const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    const active = caret !== null && caret > start && caret <= match.index + match[0].length;
    if ((quoted && !closed) || (active && !closed && !/\.[\p{L}\d]+$/u.test(path))) {
      path = path.slice(0, separator + 1);
    }
    const directory = /[\\/]$/.test(path);
    if (!path || /^(?:[a-z]:)?[\\/]+$/i.test(path)) continue;
    if (!directory && separator === -1 && !/\.[\p{L}\d]+$/u.test(path)) continue;
    const end = start + 1 + Number(quoted) + path.length + Number(closed);
    if (caret !== null && caret > start && caret < end) continue;
    spans.push({ start, end, path, directory });
    // Bound DOM work for large programmatic drafts; the rest stays plain text.
    if (spans.length === 64) break;
  }
  return spans;
}
