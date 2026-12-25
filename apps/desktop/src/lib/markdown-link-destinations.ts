type MarkdownPosition = {
  start?: { offset?: number };
  end?: { offset?: number };
};

type MarkdownNode = {
  type?: unknown;
  url?: unknown;
  value?: unknown;
  position?: MarkdownPosition;
  children?: unknown;
};

const WRAPPED_HTTP_DESTINATION = /^\(\[[^\]\r\n]+\]\((https?:\/\/\S+)\)\)$/i;
const COMMONMARK_ESCAPABLE_RE = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;
const WINDOWS_DRIVE_PATH_RE = /^[A-Za-z]:[\\/]/;
const WINDOWS_UNC_PATH_RE = /^\\\\[^\\/\s]+\\/;
const WINDOWS_RELATIVE_BACKSLASH_PATH_RE = /^\.{1,2}\\(?!\\)/;
const WINDOWS_PROSE_PATH_RE =
  /(?:[A-Za-z]:\\|\\\\[^\\/\s]+\\|\.{1,2}\\(?!\\))[^\s<>()"`'，。；：！？]+/g;
const UNPARSED_LOCAL_LINK_RE =
  /\[([^\]\r\n]+)\]\((?:<((?:[A-Za-z]:\\|\\\\[^\\/\s]+\\)[^<>\r\n]*\\)>|((?:\/(?![/\s)])|[A-Za-z]:[\\/][^\s)]|\\\\[^\\/\s]+[\\/][^\s)])(?:[^()\r\n<>"]|\([^()\r\n<>"]*\))*))\)/g;

function normalizeWrappedHttpDestination(url: string): string | null {
  return WRAPPED_HTTP_DESTINATION.exec(url)?.[1] ?? null;
}

function isAsciiPunctuation(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 0x21 && code <= 0x2f) ||
    (code >= 0x3a && code <= 0x40) ||
    (code >= 0x5b && code <= 0x60) ||
    (code >= 0x7b && code <= 0x7e)
  );
}

function isAsciiWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

function skipBacktickCodeSpan(slice: string, start: number): number {
  let tickCount = 0;
  while (start + tickCount < slice.length && slice[start + tickCount] === "`") {
    tickCount += 1;
  }
  let cursor = start + tickCount;
  while (cursor < slice.length) {
    if (slice[cursor] === "`") {
      let run = 0;
      while (cursor + run < slice.length && slice[cursor + run] === "`") {
        run += 1;
      }
      if (run === tickCount) return cursor + run;
      cursor += run;
      continue;
    }
    cursor += 1;
  }
  return start + tickCount;
}

function extractDestinationAt(
  slice: string,
  offset: number,
  inParens: boolean,
): string | null {
  let i = offset;
  while (i < slice.length && isAsciiWhitespace(slice[i])) i += 1;
  if (i >= slice.length) return null;

  if (slice[i] === "<") {
    for (let j = i + 1; j < slice.length; j += 1) {
      const ch = slice[j];
      if (ch === "\r" || ch === "\n") return null;
      if (ch === ">") return slice.slice(i + 1, j);
    }
    return null;
  }

  let parenDepth = 0;
  let j = i;
  while (j < slice.length) {
    const ch = slice[j];
    if (isAsciiWhitespace(ch)) break;
    if (ch === "\\" && j + 1 < slice.length && isAsciiPunctuation(slice[j + 1])) {
      j += 2;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
      j += 1;
      continue;
    }
    if (ch === ")") {
      if (inParens && parenDepth === 0) break;
      if (parenDepth > 0) parenDepth -= 1;
      j += 1;
      continue;
    }
    j += 1;
  }
  return j > i ? slice.slice(i, j) : null;
}

function extractInlineMarkdownDestination(slice: string, isImage: boolean): string | null {
  const openBracket = isImage ? 1 : 0;
  if (isImage && slice[0] !== "!") return null;
  if (slice[openBracket] !== "[") return null;

  let depth = 0;
  let closeBracket = -1;
  for (let i = openBracket; i < slice.length; ) {
    const ch = slice[i];
    if (ch === "`") {
      i = skipBacktickCodeSpan(slice, i);
      continue;
    }
    if (ch === "\\" && i + 1 < slice.length) {
      i += 2;
      continue;
    }
    if (ch === "[") {
      depth += 1;
    } else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        closeBracket = i;
        break;
      }
    }
    i += 1;
  }
  if (closeBracket < 0 || slice[closeBracket + 1] !== "(") return null;
  return extractDestinationAt(slice, closeBracket + 2, true);
}

function extractDefinitionDestination(slice: string): string | null {
  let i = 0;
  while (i < slice.length && slice[i] === " " && i < 3) i += 1;
  if (slice[i] !== "[") return null;
  i += 1;
  let closeBracket = -1;
  while (i < slice.length) {
    if (slice[i] === "\\" && i + 1 < slice.length) {
      i += 2;
      continue;
    }
    if (slice[i] === "]") {
      closeBracket = i;
      break;
    }
    i += 1;
  }
  if (closeBracket < 0 || slice[closeBracket + 1] !== ":") return null;
  return extractDestinationAt(slice, closeBracket + 2, false);
}

function isWindowsBackslashPath(raw: string): boolean {
  if (!raw.includes("\\")) return false;
  return (
    WINDOWS_DRIVE_PATH_RE.test(raw) ||
    WINDOWS_UNC_PATH_RE.test(raw) ||
    WINDOWS_RELATIVE_BACKSLASH_PATH_RE.test(raw)
  );
}

function normalizeRawWindowsPath(raw: string): string {
  if (raw.startsWith("\\\\\\\\")) {
    return "\\\\" + raw.slice(4).replaceAll("\\\\", "\\");
  }
  if (raw.startsWith("\\\\")) {
    return "\\\\" + raw.slice(2).replaceAll("\\\\", "\\");
  }
  return raw.replaceAll("\\\\", "\\");
}

function unescapeCommonMark(raw: string): string {
  return raw.replace(COMMONMARK_ESCAPABLE_RE, "$1");
}

function restoreProseWindowsPaths(value: string, rawSlice: string): string {
  if (rawSlice === value || !rawSlice.includes("\\")) return value;
  let updated = value;
  WINDOWS_PROSE_PATH_RE.lastIndex = 0;
  for (const match of rawSlice.matchAll(WINDOWS_PROSE_PATH_RE)) {
    const span = match[0];
    if (!isWindowsBackslashPath(span)) continue;
    const unescaped = unescapeCommonMark(span);
    const restored = normalizeRawWindowsPath(span);
    if (unescaped !== restored && updated.includes(unescaped)) {
      updated = updated.replaceAll(unescaped, restored);
    }
  }
  return updated;
}

function repairUnparsedLocalLinksInTextNode(
  child: MarkdownNode,
  rawSource: string,
): MarkdownNode[] | null {
  if (child.type !== "text" || typeof child.value !== "string") return null;
  const start = child.position?.start?.offset;
  const end = child.position?.end?.offset;
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    start < 0 ||
    end <= start ||
    end > rawSource.length
  ) {
    return null;
  }
  const rawSlice = rawSource.slice(start, end);
  if (!rawSlice.includes("](")) return null;

  UNPARSED_LOCAL_LINK_RE.lastIndex = 0;
  const nodes: MarkdownNode[] = [];
  let valueCursor = 0;
  let rawCursor = 0;
  let matchedAny = false;

  for (const match of rawSlice.matchAll(UNPARSED_LOCAL_LINK_RE)) {
    const fullRaw = match[0];
    const rawIndex = match.index ?? -1;
    if (rawIndex < rawCursor) continue;
    const rawLabel = match[1] ?? "";
    const angleWinDest = match[2];
    const bareLocalDest = match[3];
    const rawDest = (angleWinDest ?? bareLocalDest ?? "").trim();
    if (!rawLabel || !rawDest) continue;
    if (
      bareLocalDest !== undefined &&
      (/\s$/.test(bareLocalDest) || (!/\s/.test(bareLocalDest) && !bareLocalDest.endsWith("\\")))
    ) {
      continue;
    }

    const expectedUnescaped = unescapeCommonMark(fullRaw);
    const foundIndex = child.value.indexOf(expectedUnescaped, valueCursor);
    if (foundIndex < 0) continue;

    if (foundIndex > valueCursor) {
      const beforeValue = restoreProseWindowsPaths(
        child.value.slice(valueCursor, foundIndex),
        rawSlice.slice(rawCursor, rawIndex),
      );
      nodes.push({ type: "text", value: beforeValue });
    }

    const normalizedUrl = isWindowsBackslashPath(rawDest)
      ? normalizeRawWindowsPath(rawDest)
      : rawDest;
    const linkStart = start + rawIndex;
    const linkEnd = linkStart + fullRaw.length;
    nodes.push({
      type: "link",
      url: normalizedUrl,
      position: {
        start: { offset: linkStart },
        end: { offset: linkEnd },
      },
      children: [{ type: "text", value: unescapeCommonMark(rawLabel) }],
    });

    valueCursor = foundIndex + expectedUnescaped.length;
    rawCursor = rawIndex + fullRaw.length;
    matchedAny = true;
  }

  if (!matchedAny) return null;
  if (valueCursor < child.value.length) {
    const tailValue = restoreProseWindowsPaths(
      child.value.slice(valueCursor),
      rawSlice.slice(rawCursor),
    );
    nodes.push({ type: "text", value: tailValue });
  }
  return nodes;
}

function restoreWindowsBackslashes(
  node: unknown,
  rawSource: string,
  skipProse: boolean,
): void {
  if (Array.isArray(node)) {
    for (const child of node) restoreWindowsBackslashes(child, rawSource, skipProse);
    return;
  }
  if (node === null || typeof node !== "object") return;

  const current = node as MarkdownNode;
  const start = current.position?.start?.offset;
  const end = current.position?.end?.offset;
  const hasSpan =
    typeof start === "number" &&
    typeof end === "number" &&
    start >= 0 &&
    end > start &&
    end <= rawSource.length;

  if (
    hasSpan &&
    (current.type === "link" || current.type === "image" || current.type === "definition") &&
    typeof current.url === "string"
  ) {
    const rawSlice = rawSource.slice(start, end);
    const rawDest =
      current.type === "definition"
        ? extractDefinitionDestination(rawSlice)
        : extractInlineMarkdownDestination(rawSlice, current.type === "image");
    if (rawDest && isWindowsBackslashPath(rawDest)) {
      const restored = normalizeRawWindowsPath(rawDest);
      if (restored !== current.url) {
        current.url = restored;
      }
    }
  } else if (
    hasSpan &&
    !skipProse &&
    current.type === "text" &&
    typeof current.value === "string"
  ) {
    current.value = restoreProseWindowsPaths(
      current.value,
      rawSource.slice(start, end),
    );
  }

  const nextSkipProse =
    skipProse ||
    current.type === "code" ||
    current.type === "inlineCode" ||
    current.type === "html" ||
    current.type === "link" ||
    current.type === "image" ||
    current.type === "definition";

  if (!nextSkipProse && Array.isArray(current.children)) {
    const nextChildren: unknown[] = [];
    for (const child of current.children) {
      const repaired =
        child && typeof child === "object"
          ? repairUnparsedLocalLinksInTextNode(child as MarkdownNode, rawSource)
          : null;
      if (repaired) {
        nextChildren.push(...repaired);
      } else {
        restoreWindowsBackslashes(child, rawSource, nextSkipProse);
        nextChildren.push(child);
      }
    }
    current.children = nextChildren;
    return;
  }

  restoreWindowsBackslashes(current.children, rawSource, nextSkipProse);
}

function normalizeLinks(node: unknown): void {
  if (Array.isArray(node)) {
    for (const child of node) normalizeLinks(child);
    return;
  }
  if (node === null || typeof node !== "object") return;

  const current = node as MarkdownNode;
  if (current.type === "link" && typeof current.url === "string") {
    const normalized = normalizeWrappedHttpDestination(current.url);
    if (normalized) current.url = normalized;
  }
  normalizeLinks(current.children);
}

/**
 * Repair a nested linked-host wrapper in an HTTP(S) Markdown destination
 * before rehype-sanitize validates the URL. Other link destinations are kept
 * unchanged, so this cannot enable additional protocols.
 */
export function remarkNormalizeWrappedMarkdownLinkDestinations() {
  return (tree: unknown) => normalizeLinks(tree);
}

/**
 * CommonMark unescapes backslash-punctuation pairs (`\.`, `\_`, `\-`, `\[`, ...)
 * inside link/image destinations and prose text, which silently drops path
 * separators in Windows paths such as `C:\Users\Lenovo\.pi-desktop\scratch\...`.
 * Recover the literal Windows path from the raw block source before local
 * link/image plugins encode the destination.
 */
export function remarkPreserveWindowsLinkBackslashes(source?: string) {
  const transform = (tree: unknown, file?: { value?: unknown }) => {
    const rawSource =
      typeof source === "string"
        ? source
        : typeof file?.value === "string"
          ? file.value
          : undefined;
    if (!rawSource || (!rawSource.includes("\\") && !rawSource.includes("]("))) return;
    restoreWindowsBackslashes(tree, rawSource, false);
  };
  return function remarkPreserveWindowsLinkBackslashesPlugin(
    maybeTree?: unknown,
    maybeFile?: { value?: unknown },
  ) {
    if (
      maybeTree &&
      typeof maybeTree === "object" &&
      "type" in (maybeTree as Record<string, unknown>)
    ) {
      transform(maybeTree, maybeFile);
      return;
    }
    return transform;
  };
}
