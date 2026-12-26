/**
 * Detection and resolution of file/URL references in chat content so the
 * transcript can preview them: HTML in the work-panel browser, other files
 * with the OS default handler, URLs in the embedded browser.
 *
 * File detection is deliberately conservative: a bare token only counts as a
 * file when it carries a known extension, so ordinary dotted identifiers in
 * prose (`store.messages`) stay plain text. Explicit `@path` tokens from the
 * composer (D124 / D320) are accepted even when quoted or absolute.
 *
 * Path tokens recognize Unicode letters and digits, spaces, and Windows drive
 * paths. Absolute candidates stay whole for main-process resolution, which
 * checks the allowed roots before opening anything. Home paths stay plain.
 *
 * Relative paths are workspace-rooted unless they start with `./` or `../`,
 * in which case they resolve against an optional markdown-file directory and
 * still cannot escape the workspace (D322).
 */

import { formatSessionLink, parseSessionLinkToken, virtualOutputPath } from "@pi-desktop/shared";
import {
  CHAT_LINK_SCAN_LIMITS,
  createChatLinkScanBudget,
  isTerminalFileToken,
  KNOWN_BARE_CHAT_FILES,
  scanChatLinkCandidates,
  spendChatLinkScanWork,
  type ChatLinkScanBudget,
  type ChatLinkScanStats,
} from "./chat-link-scanner.ts";
import { beginRenderDiagnostic } from "./render-diagnostics.ts";

const KNOWN_EXTS = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "json", "jsonc", "json5", "jsonl", "ndjson",
  "css", "scss", "sass", "less", "html", "htm", "xhtml", "md", "mdx", "markdown",
  "txt", "log", "rs", "py", "go", "rb", "sh", "zsh", "bash", "ps1", "bat",
  "yml", "yaml", "toml", "sql", "swift", "kt", "java", "c", "h", "cpp", "hpp",
  "cs", "php", "lua", "r", "vue", "svelte", "astro", "prisma", "graphql", "gql",
  "proto", "diff", "patch", "tex", "xml", "ini", "cfg", "conf", "env", "lock",
  "properties", "plist",
  "svg", "png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "heic", "tif", "tiff",
  "mp4", "m4v", "mov", "webm", "mkv", "avi", "ogv", "oga", "weba", "mp3", "wav", "m4a", "flac", "ogg", "aac", "opus",
  "pdf", "csv", "tsv", "xlsx", "xls", "ods", "docx", "doc", "pptx", "ppt", "rtf",
  "db", "sqlite", "sqlite3", "zip", "tar", "gz",
]);

const FILE_TOKEN_RE =
  /^(?:(?:[A-Za-z]:[\\/]|~[\\/]|\\\\|\/\/|[\\/])|(?:\.{1,2}[\\/])?)[\p{L}\p{N}_@+. -]+(?:[\\/][\p{L}\p{N}_@+. -]+)*(?::\d+(?::\d+|-\d+)?|#[lL]\d+(?:-[lL]?\d+)?)?$/u;

const AT_QUOTED_RE = /^@"([^"\r\n]+)"(:\d+(?::\d+|-\d+)?|#L\d+(?:-L?\d+)?)?$/iu;
const PACKAGE_PIN = /^@?[\w.-]+\/[\w.-]+@v?\d+(?:\.\d+){1,3}(?:[-+][\w.+-]+)?$/i;
const VERSION_TAIL = /(?:^|[\s@/\\-])v?\d+(?:\.\d+){1,3}(?:[-+][\w.-]+)?$/i;
const POSITION_SUFFIX = /(?::(\d+)(?::(\d+)|-(\d+))?|#L(\d+)(?::(\d+)|-L?(\d+))?)$/iu;

export function isHttpUrl(text: string): boolean {
  return /^https?:\/\/\S+$/i.test(text.trim());
}

export function isHtmlFilePath(path: string): boolean {
  return /\.html?$/i.test(path);
}

function stripLineRef(path: string): string {
  return path.replace(POSITION_SUFFIX, "");
}

/** Trailing line, column, range, or GitHub line anchor on a file token. */
export function parseFileRefPosition(
  text: string,
): { line: number; column?: number } | null {
  const token = text.trim().replace(/[.,!?;:，。！？；：]+$/u, "");
  return positionAtEnd(token)?.position ?? null;
}

function positionAtEnd(text: string) {
  const match = POSITION_SUFFIX.exec(text);
  if (!match) return null;
  const line = Number(match[1] ?? match[4]);
  if (!Number.isFinite(line) || line < 1) return null;
  const columnText = match[2] ?? match[5];
  const column = columnText === undefined ? undefined : Number(columnText);
  if (column !== undefined && (!Number.isFinite(column) || column < 1)) return null;
  const rangeEnd = match[3] ?? match[6];
  if (rangeEnd !== undefined && (!Number.isFinite(Number(rangeEnd)) || Number(rangeEnd) < line)) return null;
  return { path: text.slice(0, match.index), position: { line, ...(column !== undefined ? { column } : {}) } };
}

/** The stable filename inside a composer-generated scratch paste. */
export function pastedFileName(leaf: string): string {
  return leaf.replace(/^pasted-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-(?=.)/i, "");
}

function leafName(path: string): string {
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
  const leaf = normalized.slice(normalized.lastIndexOf("/") + 1) || path;
  // Older user messages have only the generated staging path. Its suffix is
  // the spelling retained on disk, including any underscores from import.
  if (/\/\.pi-desktop\/scratch\/[a-z0-9_-]+\/pasted\/[^/]+$/i.test(normalized)) {
    return pastedFileName(leaf);
  }
  return leaf;
}

function isLikelyFilePath(path: string): boolean {
  const normalized = path.replaceAll("\\", "/");
  const base = normalized.split("/").pop() ?? "";
  const dotIndex = base.lastIndexOf(".");
  const ext = dotIndex > 0 ? base.slice(dotIndex + 1).toLowerCase() : "";
  const baseExt = ext.replace(/[+@-][\p{L}\p{N}_@+-]*$/u, "");
  if (normalized.includes("/")) {
    if (baseExt && baseExt.length <= 8) return true;
    if (KNOWN_BARE_CHAT_FILES.has(base)) return true;
    return false;
  }
  if (KNOWN_BARE_CHAT_FILES.has(base)) return true;
  return KNOWN_EXTS.has(baseExt);
}

function isAbsoluteFilePath(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
}

type MarkdownFileTarget = { path: string; line?: number; column?: number };

// Split URI syntax before decoding: %23 and %3F in a filename are data,
// not a line anchor or a query. A Markdown destination has no composer @ sigil.
function markdownFileDestination(href: string): MarkdownFileTarget | null {
  const end = href.search(/[?#]/);
  const rawPath = end < 0 ? href : href.slice(0, end);
  if (!rawPath) return null;
  const suffix = positionAtEnd(rawPath);
  const path = safeDecodeUri(suffix?.path ?? rawPath);
  if (!path || /[\r\n\0]/.test(path)) return null;
  if (/^[a-z][a-z\d+.-]*:/i.test(path) && !/^[A-Za-z]:[\\/]/.test(path)) return null;
  // NAME:12 can also be an opaque URI. Require file evidence on an
  // ambiguous bare name; ./name:12 stays explicit for every filename.
  if (suffix && /^[a-z][a-z\d+.-]*:/i.test(rawPath) && !isAbsoluteFilePath(path)) {
    if (/^(?:data|file|https?|ircs?|javascript|mailto|tel|xmpp)$/i.test(path)) return null;
    if (!isLikelyFilePath(path) && !/^[A-Z][A-Z\d_-]+$/.test(path)) return null;
  }
  const hash = href.indexOf("#");
  const anchor = hash < 0 ? null : positionAtEnd(href.slice(hash));
  return { path, ...(anchor?.path === "" ? anchor.position : suffix?.position) };
}

/** Only a canonical local session token may become an in-app action. */
export function markdownSessionId(value: string): string | null {
  const id = parseSessionLinkToken(value);
  return id && formatSessionLink(id) === value ? id : null;
}

function virtualOutputHref(url: string): string | undefined {
  const hash = url.indexOf("#");
  const path = virtualOutputPath(hash < 0 ? url : url.slice(0, hash));
  if (!path) return;
  const anchor = hash < 0 ? null : positionAtEnd(url.slice(hash));
  if (hash >= 0 && anchor?.path !== "") return;
  return fileTargetHref({ path, ...anchor?.position });
}

function stripNonRootTrailingSlash(path: string): string | null {
  if (!/[\\/]$/.test(path)) return path;
  const stripped = path.replace(/[\\/]+$/, "");
  // Keep bare filesystem roots (`/`, `C:/`, `\\`) and bare UNC hosts (`\\server\`) inert.
  if (!stripped || /^[A-Za-z]:$/.test(stripped) || /^(?:\\\\|\/\/)[^\\/]+$/.test(stripped)) {
    return null;
  }
  return stripped;
}

function normalizeMarkdownFilePath(url: string): string {
  if (markdownSessionId(url)) return encodeURIComponent(url);
  const output = virtualOutputHref(url);
  if (output) return output;
  // Convert file URLs to references before sanitization, never native links.
  // Main still verifies the resulting path on click.
  if (/^file:/i.test(url)) {
    try {
      const file = new URL(url);
      if (file.hostname && file.hostname !== "localhost") return url;
      if (file.search || (file.hash && positionAtEnd(file.hash)?.path !== "")) return url;
      const pathname = file.pathname.replace(/^\/(?=[A-Za-z]:\/)/, "");
      const target = markdownFileDestination(pathname + file.hash);
      if (!target || !isAbsoluteFilePath(target.path)) return url;
      const normalized = target.line === undefined
        ? stripNonRootTrailingSlash(target.path)
        : target.path;
      if (!normalized || /[\\/]$/.test(normalized)) return url;
      return fileTargetHref({ ...target, path: normalized });
    } catch {
      return url;
    }
  }
  // A raw drive or filename:line can look like a URI scheme to the
  // sanitizer. Encode the path, not the position, before it reaches rehype.
  const target = markdownFileDestination(url);
  if (!target) return url;
  const normalized = target.line === undefined
    ? stripNonRootTrailingSlash(target.path)
    : target.path;
  if (!normalized || /[\\/]$/.test(normalized)) return url;
  const normalizedTarget = normalized === target.path ? target : { ...target, path: normalized };
  return normalizedTarget.line !== undefined || /^[A-Za-z]:[\\/]/.test(normalized) || normalized.startsWith("\\\\")
    ? fileTargetHref(normalizedTarget) : url;
}

/**
 * Returns the cleaned path when `text` plausibly names a file (trailing
 * `:line[:col]` refs are stripped), otherwise null. A leading `@` — the
 * composer's file-reference sigil (D124) — is accepted and stripped so
 * `@src/a.ts` previews like `src/a.ts`.
 */
export function parseFileRef(text: string): string | null {
  let raw = text.trim();
  if (!raw || raw.length > 512) return null;
  if (raw.startsWith("@")) raw = raw.slice(1);
  if (!raw || !FILE_TOKEN_RE.test(raw)) return null;
  const path = stripLineRef(raw);
  return isLikelyFilePath(path) ? path : null;
}

/**
 * Unwrap the composer sigil before parsing the position, so both
 * @"my file.ts:2" and @"my file.ts":2 keep their line number.
 */
function atFileToken(raw: string): string | null {
  const quoted = AT_QUOTED_RE.exec(raw);
  if (quoted) return quoted[1] + (quoted[2] ?? "");
  return /^@[^"\s]+$/u.test(raw) && !PACKAGE_PIN.test(raw) ? raw.slice(1) : null;
}

/** Parent directory of a workspace-relative (or POSIX) file path. */
export function fileDirOf(path: string): string {
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
  const index = normalized.lastIndexOf("/");
  return index <= 0 ? "" : normalized.slice(0, index);
}

export function safeDecodeUri(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isDotRelative(path: string): boolean {
  return (
    path === "." ||
    path === ".." ||
    path.startsWith("./") ||
    path.startsWith("../")
  );
}

/** Collapse `.` / `..` and reject any walk that leaves the workspace. */
function normalizeWorkspaceRel(path: string): string | null {
  const segments: string[] = [];
  for (const segment of path.replaceAll("\\", "/").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.length > 0 ? segments.join("/") : null;
}

/**
 * Map a chat-mentioned path onto a workspace-relative path accepted by the
 * fs panel IPC. Absolute paths must live under the workspace root.
 * Unprefixed relative paths are workspace-rooted. `./` and `../` resolve
 * against `baseDir` (the viewed markdown file's directory) when provided,
 * otherwise against the workspace root. `~`, parent escapes, and paths
 * outside the root return null.
 */
export function toWorkspaceRel(
  path: string,
  root?: string | null,
  baseDir?: string | null,
): string | null {
  if (!path) return null;
  if (path.startsWith("~")) return null;
  const normalizedPath = path.replaceAll("\\", "/");

  let rel: string;
  if (isAbsoluteFilePath(path)) {
    if (!root) return null;
    const cleanRoot = root.replaceAll("\\", "/").replace(/\/+$/, "");
    const windowsPath = /^[A-Za-z]:\//.test(normalizedPath);
    const comparisonPath = windowsPath ? normalizedPath.toLowerCase() : normalizedPath;
    const comparisonRoot = windowsPath ? cleanRoot.toLowerCase() : cleanRoot;
    if (!comparisonPath.startsWith(comparisonRoot + "/")) return null;
    rel = normalizedPath.slice(cleanRoot.length + 1);
  } else if (isDotRelative(normalizedPath)) {
    const base = (baseDir ?? "").replaceAll("\\", "/").replace(/\/+$/, "");
    rel = base ? `${base}/${normalizedPath}` : normalizedPath;
  } else {
    rel = normalizedPath;
  }

  return normalizeWorkspaceRel(rel);
}

export type ChatPreviewTarget =
  | { kind: "file"; path: string; line?: number; column?: number; directory?: boolean }
  | { kind: "url"; url: string }
  | { kind: "session"; sessionId: string };

function fileTargetHref({ path, line, column }: MarkdownFileTarget): string {
  // Preserve normal relative hrefs; escape literal delimiters and drive/UNC
  // prefixes. A source position travels separately from filename characters.
  const href = /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\") || path.startsWith("//")
    ? encodeURIComponent(path) : path.replace(/[%?#:]/g, encodeURIComponent);
  return line === undefined ? href : `${href}#L${line}${column === undefined ? "" : `:${column}`}`;
}

/** Resolve one raw chat token into a previewable target, or null. */
export function resolvePreviewTarget(
  text: string,
  root?: string | null,
  baseDir?: string | null,
): ChatPreviewTarget | null {
  const trimmed = text.trim();
  const sessionId = markdownSessionId(trimmed);
  if (sessionId) return { kind: "session", sessionId };
  if (isHttpUrl(trimmed)) return { kind: "url", url: trimmed };
  if (!trimmed || trimmed.length > CHAT_LINK_SCAN_LIMITS.maxFileCandidateCodeUnits) return null;
  const explicit = trimmed.startsWith("@");
  const token = explicit ? atFileToken(trimmed) : trimmed;
  if (!token) return null;
  const clean = token.replace(/[.,!?;:，。！？；：]+$/u, "");
  const located = positionAtEnd(clean);
  const file = explicit ? (located?.path ?? token) : parseFileRef(located?.path ?? token);
  if (!file) return null;
  const explicitDirectory =
    explicit &&
    !located &&
    /[\\/]$/.test(file) &&
    !/^(?:[a-z]:)?[\\/]+$/i.test(file) &&
    !/^[a-z][\w+.-]*:\/\//i.test(file) &&
    !file.includes("@");
  if (explicit && !explicitDirectory && !isLikelyFilePath(file)) return null;
  if (!explicit && !isAbsoluteFilePath(file) && !/^\.{1,2}[\\/]/.test(file) &&
      (PACKAGE_PIN.test(file) || (VERSION_TAIL.test(file) && !KNOWN_EXTS.has(file.slice(file.lastIndexOf(".") + 1).toLowerCase())))) return null;
  const normalizedFile = explicitDirectory && isAbsoluteFilePath(file)
    ? file.replace(/[\\/]+$/, "")
    : file;
  const path = isAbsoluteFilePath(normalizedFile) ? normalizedFile : toWorkspaceRel(normalizedFile, root, baseDir);
  return path
    ? { kind: "file", path, ...located?.position, ...(explicitDirectory ? { directory: true } : {}) }
    : null;
}

/** Route a plain click on a local Markdown link through the existing file opener. */
export function handleMarkdownFileLinkClick(
  event: { preventDefault(): void },
  href: string,
  root: string | null | undefined,
  baseDir: string | undefined,
  openFileRef: (path: string, baseDir?: string, mimeType?: string,
    options?: { line?: number; column?: number; allowDirectory?: boolean }) => void,
): boolean {
  const target = markdownLinkFileTarget(href, root, baseDir);
  if (!target) return false;
  event.preventDefault();
  // The link names its target deliberately, so an extension-less directory
  // destination opens in the file manager instead of missing (issue #2113).
  if (target.line !== undefined) {
    openFileRef(target.path, baseDir, undefined, {
      line: target.line,
      column: target.column,
      allowDirectory: true,
    });
  } else {
    openFileRef(target.path, baseDir, undefined, { allowDirectory: true });
  }
  return true;
}

/**
 * The file a local Markdown link destination names, shared by click and the
 * context menu. A link destination is an explicit reference, so an absolute
 * path counts even without a file extension (`/etc/hosts`, `.../Makefile`):
 * the extension heuristic only keeps prose from turning into chips. The main
 * process still decides whether the file exists and may open (ADR 0339).
 */
export function markdownLinkFileTarget(
  href: string,
  root: string | null | undefined,
  baseDir: string | null | undefined,
): MarkdownFileTarget | null {
  const target = markdownFileDestination(href.trim());
  if (!target) return null;
  if (isAbsoluteFilePath(target.path)) {
    const normalized = target.line === undefined
      ? stripNonRootTrailingSlash(target.path)
      : target.path;
    if (!normalized || /[\\/]$/.test(normalized)) return null;
    return normalized === target.path ? target : { ...target, path: normalized };
  }
  if (target.line === undefined && (target.path === "." || target.path === "./" || target.path === ".\\")) {
    const base = (baseDir ?? "").replaceAll("\\", "/").replace(/\/+$/, "");
    return { path: base || "." };
  }
  const path = toWorkspaceRel(target.path, root, baseDir);
  return path ? { ...target, path } : null;
}

/** Tool-call args → preview target (Read/Write/Edit paths, fetch URLs). */
export function getToolPreviewTarget(
  args: unknown,
  root?: string | null,
): ChatPreviewTarget | null {
  if (!args || typeof args !== "object") return null;
  const record = args as Record<string, unknown>;
  for (const key of ["path", "file_path", "filePath"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      const raw = value.trim();
      if (isAbsoluteFilePath(raw)) return { kind: "file", path: raw };
      const rel = toWorkspaceRel(raw, root);
      if (rel) return { kind: "file", path: rel };
      return null;
    }
  }
  const url = record["url"];
  if (typeof url === "string" && isHttpUrl(url)) {
    return { kind: "url", url: url.trim() };
  }
  return null;
}

export type ChatTextSegment =
  | { kind: "text"; text: string }
  | {
      kind: "target";
      text: string;
      /** Compact leaf label for file chips; the raw token for URLs. */
      label: string;
      target: ChatPreviewTarget;
    };

// Unmarked first-segment spaces cannot be distinguished from prose. Retry
// after common introducers so ordinary bare file links still work.
const PROSE_INTRODUCERS = new Set([
  "a", "an", "the", "and", "or", "plus", "because", "with", "then", "against", "i", "is", "this", "please",
  "see", "open", "read", "view", "check", "show", "find", "edit",
  "update", "fix", "inspect", "compare", "review", "use", "add", "remove",
  "write", "create", "created", "delete", "rename", "move", "copy",
  "change", "saved", "generated", "和", "与", "再看", "然后", "接着",
  "打开", "请看", "先看", "查看", "读取", "编辑",
]);
function spacedRefDisposition(
  raw: string,
  source: string,
  start: number,
  budget: ChatLinkScanBudget,
  stats: ChatLinkScanStats,
): "accept" | "retry" | "skip" | "exhausted" {
  if (isAbsoluteFilePath(raw) || raw.startsWith("@") || isHttpUrl(raw)) return "accept";
  // A bare dotted product name immediately followed by its version (Node.js
  // v24.1.0) is not a file. Do not apply this guess to explicit or rooted refs.
  const end = start + raw.length;
  if (!/[\\/:#\s]/.test(raw) && /[ \t]/.test(source[end] ?? "")) {
    const following = source.slice(end, end + 64);
    if (!spendChatLinkScanWork(budget, stats, following.length)) return "exhausted";
    if (/^[ \t]+v?\d+(?:\.\d+)+\b/i.test(following)) return "skip";
  }
  const firstSegment = raw.split(/[\\/]/, 1)[0];
  if (!firstSegment.includes(" ")) {
    if (start > 0 && /[ \t]/u.test(source[start - 1])) {
      if (!spendChatLinkScanWork(budget, stats, 1)) return "exhausted";
      let previousStart = start - 1;
      let inspected = 0;
      const separator = /[\s(),!?;:，。！？；：()[\]{}<>"']/u;
      while (previousStart > 0 && inspected < CHAT_LINK_SCAN_LIMITS.maxFileCandidateCodeUnits) {
        if (!spendChatLinkScanWork(budget, stats, 1)) return "exhausted";
        inspected += 1;
        if (separator.test(source[previousStart - 1])) {
          break;
        }
        previousStart -= 1;
      }
      const previousWord = source.slice(previousStart, start - 1).toLowerCase();
      const previousLooksLikeFile = /[./\\]/u.test(previousWord) ||
        /\.[A-Za-z0-9]{1,8}(?:[+@-][\p{L}\p{N}_@+-]*)?$/u.test(previousWord) ||
        /\p{Script=Han}/u.test(previousWord);
      if (
        previousWord &&
        inspected < CHAT_LINK_SCAN_LIMITS.maxFileCandidateCodeUnits &&
        !previousLooksLikeFile &&
        !PROSE_INTRODUCERS.has(previousWord)
      ) return "skip";
    }
    return "accept";
  }
  const firstWord = firstSegment.slice(0, firstSegment.indexOf(" ")).toLowerCase();
  return PROSE_INTRODUCERS.has(firstWord) ? "retry" : "skip";
}

function splitChatTextWithBudget(
  text: string,
  root?: string | null,
  baseDir?: string | null,
  budget: ChatLinkScanBudget = createChatLinkScanBudget(),
): ChatTextSegment[] {
  const segments: ChatTextSegment[] = [];
  let last = 0;
  const { candidates } = scanChatLinkCandidates(
    text,
    budget,
    (raw) => resolvePreviewTarget(raw, root, baseDir),
    spacedRefDisposition,
  );
  for (const { start, end, raw, target } of candidates) {
    if (start < last) continue;
    if (start > last) segments.push({ kind: "text", text: text.slice(last, start) });
    const label =
      target.kind === "file" ? leafName(target.path) : raw;
    segments.push({ kind: "target", text: raw, label, target });
    last = end;
  }
  if (segments.length === 0) return [{ kind: "text", text }];
  if (last < text.length) segments.push({ kind: "text", text: text.slice(last) });
  return segments;
}

/**
 * Split plain chat text (user messages) into literal runs and previewable
 * references. Unresolvable candidates stay literal text. File targets carry a
 * leaf-name `label` so the transcript can render composer-like chips (D320).
 */
export function splitChatText(
  text: string,
  root?: string | null,
  baseDir?: string | null,
): ChatTextSegment[] {
  return splitChatTextWithBudget(text, root, baseDir);
}

/** Minimal mdast node the markdown rewriter understands. */
export type MdastNode = {
  type: string;
  value?: string;
  url?: string;
  children?: MdastNode[];
  data?: { hProperties: { dataInferredFilename: string } };
};

// Only generated leaf names need confirmation. Authored destinations, @refs
// and paths with directory context retain their existing click behavior.
function inferredFilename(target: ChatPreviewTarget, text: string): Pick<MdastNode, "data"> {
  if (target.kind !== "file" || text.trimStart().startsWith("@") || /[\\/]/.test(text)) return {};
  return { data: { hProperties: { dataInferredFilename: "true" } } };
}

const SKIP_MDAST = new Set([
  "code",
  "link",
  "linkReference",
  "image",
  "definition",
  "html",
]);

function isSingleInlineReference(value: string): boolean {
  if (!/\s/.test(value) || value.startsWith('@"')) return true;
  if (!/^[^\s/\\]*[/\\]/.test(value)) return false;
  const words = value.split(/\s+/);
  return !words.slice(0, -1).some(isTerminalFileToken) && !words.slice(1).some(word => /^--?\w/.test(word));
}

function normalizeMarkdownLinkDestination(node: MdastNode): void {
  if ((node.type === "link" || node.type === "definition") && typeof node.url === "string") {
    node.url = normalizeMarkdownFilePath(node.url);
  }
}

/**
 * Turn file/URL tokens in prose and whole inline-code spans into links.
 * Existing link labels are presentation only; their destination wins.
 */
export function linkifyMdastTree(
  tree: MdastNode | null | undefined,
  root?: string | null,
  baseDir?: string | null,
): void {
  const budget = createChatLinkScanBudget();
  const finishDiagnostic = beginRenderDiagnostic("markdown-linkify-tree");
  let inputNodeCount = 0;
  let sourceLength = 0;
  walk(tree, false);
  finishDiagnostic({
    inputNodeCount,
    sourceLength,
    linkCount: budget.links,
    workCodeUnits: budget.workCodeUnits,
    reason: budget.workCodeUnits >= CHAT_LINK_SCAN_LIMITS.maxScanWorkCodeUnits
      ? "scan-budget"
      : budget.links >= CHAT_LINK_SCAN_LIMITS.maxLinks
        ? "link-limit"
        : undefined,
  });

  function walk(node: MdastNode | null | undefined, skip: boolean, htmlLabel?: { open: boolean }) {
    if (!node || typeof node.type !== "string") return;
    inputNodeCount += 1;
    normalizeMarkdownLinkDestination(node);
    if ((node.type === "text" || node.type === "inlineCode") && typeof node.value === "string") {
      sourceLength += node.value.length;
    }
    const nextSkip = skip || SKIP_MDAST.has(node.type);
    // Inline HTML tags are siblings in mdast, even when their label spans
    // emphasis nodes. Do not create an inner link before rehypeRaw sees them.
    if (node.type === "paragraph" || node.type === "heading" || node.type === "tableCell") htmlLabel = { open: false };
    if (!node.children) return;
    const next: MdastNode[] = [];
    for (const child of node.children) {
      if (!child || typeof child.type !== "string") continue;
      if (htmlLabel && child.type === "html" && /^<\/?a(?=[\s/>])/i.test(child.value ?? "")) {
        if (nextSkip) continue; // a raw tag inside a Markdown link label
        htmlLabel.open = !child.value?.startsWith("</");
      }
      if (htmlLabel?.open && (child.type === "link" || child.type === "linkReference")) {
        walk(child, true, htmlLabel);
        next.push(...(child.children ?? []));
        continue;
      }
      const detect = !nextSkip && !htmlLabel?.open;
      if (detect && child.type === "inlineCode" && typeof child.value === "string") {
        // Keep prose and commands inert. A space is meaningful in an explicit
        // @ref or after a path separator, not evidence of a filename itself.
        let target: ChatPreviewTarget | null = null;
        const withinBudget =
          child.value.length <= CHAT_LINK_SCAN_LIMITS.maxFileCandidateCodeUnits &&
          budget.fileCandidates < CHAT_LINK_SCAN_LIMITS.maxFileCandidates &&
          budget.links < CHAT_LINK_SCAN_LIMITS.maxLinks &&
          budget.workCodeUnits + child.value.length * 2 <=
            CHAT_LINK_SCAN_LIMITS.maxScanWorkCodeUnits;
        if (withinBudget) {
          budget.fileCandidates += 1;
          budget.workCodeUnits += child.value.length * 2;
          const value = child.value.trim();
          target = isSingleInlineReference(value)
            ? resolvePreviewTarget(value, root, baseDir)
            : null;
          if (target) budget.links += 1;
        }
        if (target) {
          const url =
            target.kind === "url"
              ? target.url
              : target.kind === "session"
                ? encodeURIComponent(formatSessionLink(target.sessionId))
                : fileTargetHref(target);
          next.push({
            type: "link",
            url,
            ...inferredFilename(target, child.value),
            children: [child],
          });
          continue;
        }
      }
      if (detect && child.type === "text" && typeof child.value === "string") {
        const segments = splitChatTextWithBudget(child.value, root, baseDir, budget);
        if (segments.length === 1 && segments[0].kind === "text") {
          next.push(child);
          continue;
        }
        for (const segment of segments) {
          if (segment.kind === "text") {
            next.push({ type: "text", value: segment.text });
            continue;
          }
          const url =
            segment.target.kind === "url"
              ? segment.target.url
              : segment.target.kind === "session"
                ? encodeURIComponent(formatSessionLink(segment.target.sessionId))
                : fileTargetHref(segment.target);
          next.push({
            type: "link",
            url,
            ...inferredFilename(segment.target, segment.text),
            children: [{ type: "text", value: segment.text }],
          });
        }
        continue;
      }
      walk(child, nextSkip, htmlLabel);
      next.push(child);
    }
    node.children = next;
  }
}

/**
 * unified attacher for the chat file-link pass. `ReactMarkdown` / unified
 * call the plugin with options at freeze time and expect a transformer
 * back; returning the transformer itself makes unified invoke it with
 * `tree === undefined` and crash on `tree.type` when a session paints.
 */
export function remarkChatFileLinks(
  root?: string | null,
  baseDir?: string | null,
) {
  return function remarkChatFileLinksPlugin() {
    return (tree: MdastNode) => {
      linkifyMdastTree(tree, root, baseDir);
    };
  };
}
