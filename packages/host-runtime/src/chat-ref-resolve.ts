import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import type {
  FsChatRefMatch,
  ChatRefLookup,
  FsChatRefProjectRoot,
  FsChatRefRoot,
  FsChatRefResolveResult,
} from "@pi-desktop/shared";
import { isAttachmentBlobRef, isIgnoredName, resolveRealPathWithinRoot } from "./workspace-files.js";
import { resolveExternalPath } from "./external-files.js";
import { extendedWorkspaceMatches, workspaceSearchListing } from "./fs-index.js";

/**
 * Partial-path completion for a file reference the agent printed in chat.
 *
 * An agent that works on `/root/dir/openimage.js` routinely names only
 * `openimage.js` in its prose. The transcript linkified that token against the
 * workspace root alone, so the click resolved to a path that does not exist and
 * the work panel painted an empty state instead of the file.
 *
 * Resolution order is the product contract:
 *
 *   1. an absolute reference only names that exact file inside a known root;
 *   2. an `attachments/<sha256>` blob names a stored file by hash rather than
 *      by path, so it resolves against the attachment store directly;
 *   3. otherwise the roots are searched in priority order — the open project
 *      first, the session's own scratch store second, the attachment blob
 *      store last — and the first root that answers wins, so the project is
 *      searched to exhaustion before the scratch store is considered;
 *   4. inside one root an exact path wins; a shorthand resolves only when the
 *      complete supplied suffix matches one safe file. Ambiguous or shortened
 *      suffixes remain unresolved. An exact reference may additionally name a
 *      real directory when the caller passes `allowDirectory` (issue #2113);
 *      a shorthand never resolves to a directory.
 */

export type ChatRefRoots = {
  /**
   * Every folder of the open project, primary first (ADR 0249). A single-folder
   * project is a one-element list, so callers never special-case it.
   */
  project?: readonly FsChatRefProjectRoot[] | null;
  scratch?: string | null;
  /**
   * Roots an absolute reference may name without being searched by shorthand.
   *
   * A generated image lives in the scratch store of the session that produced
   * it, and the user clicks it from whatever conversation they are reading —
   * usually a later one. Every read guard (`fsRead`, `fsOpen`, the image
   * reader, `fsReveal`) already accepts the whole scratch store, so completing
   * against the session's own store alone reported a restriction for a file the
   * app can open. These entries widen the absolute-path check only: a shorthand
   * still searches the session's own root, so it never lands in another
   * session's files.
   */
  containment?: readonly ChatRefContainmentRoot[] | null;
  attachments?: string | null;
};

/** A root an absolute reference may name, though no shorthand searches it. */
export type ChatRefContainmentRoot = { kind: FsChatRefRoot; path: string };

/** A root to search, and — for a project folder — which folder it is. */
type ChatRefRootEntry = {
  kind: FsChatRefRoot;
  path: string;
  sessionScratch?: boolean;
  projectRoot?: FsChatRefProjectRoot;
};

type CanonicalChatRefRoot = ChatRefRootEntry & { realPath: string | null };

const MAX_REF_LENGTH = 512;
const ATTACHMENT_HASH_PATTERN = /^[0-9a-f]{64}$/i;
/** Bound for the scratch/attachment walk; those trees are small by design. */
const MAX_ROOT_WALK_ENTRIES = 4000;

/**
 * Windows and macOS compare filenames case-insensitively; Linux does not.
 * An exact-case match still wins on a tie, so this only widens the net.
 */
const CASE_INSENSITIVE_FS =
  process.platform === "win32" || process.platform === "darwin";

function toPosix(value: string): string {
  return String(value).replaceAll("\\", "/");
}

function matchesSegment(candidate: string, wanted: string): boolean {
  if (candidate === wanted) return true;
  return CASE_INSENSITIVE_FS && candidate.toLowerCase() === wanted.toLowerCase();
}

/**
 * Already-parsed paths must not be reinterpreted as raw composer syntax.
 * This affects spelling only, never containment, indexing or file access.
 */
function cleanRef(raw: string, options: ChatRefResolveOptions = {}): string {
  const text = String(raw ?? "").trim();
  if (text.includes("\0")) return "";
  const value = options.literalPath ? text : stripRefDecorations(text)
    .replace(/(?::\d+(?::\d+|-\d+)?|#L\d+(?:-L?\d+)?)$/i, "");
  return normalizeDriveRef(value);
}

/** Ordinary paths need no new field on a request to an older remote host. */
export function chatRefNeedsLiteralPath(ref: string): boolean {
  return cleanRef(ref) !== cleanRef(ref, { literalPath: true });
}

/**
 * A chat link may root a Windows drive path the way a POSIX example does:
 * `/f:/project/file.md` instead of `F:\project\file.md`. Both the transcript's
 * Markdown links and the agent's own prose spell paths that way, and on Windows
 * the leading `/` turns the drive into an ordinary directory name — `resolve()`
 * builds `F:\f:\project\file.md`, `realpath` misses, and a file that exists is
 * reported as missing.
 *
 * Only that shape is repaired here. Existence, root priority, and containment
 * stay the resolver's own decisions, and a POSIX host keeps `/c:/...`, which is
 * a real path there.
 */
const POSIX_ROOTED_DRIVE = /^\/+([A-Za-z]):\//;

function normalizeDriveRef(value: string): string {
  if (process.platform !== "win32") return value;
  const match = POSIX_ROOTED_DRIVE.exec(value);
  return match ? `${match[1].toUpperCase()}:/${value.slice(match[0].length)}` : value;
}

function stripRefDecorations(raw: string): string {
  let value = raw.trim();
  if (value.startsWith("@")) value = value.slice(1).trim();
  if (value.length >= 2 && value.startsWith("\"") && value.endsWith("\"")) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

export type ParsedChatRef = {
  /** Path segments with `.` dropped and `..` collapsed. */
  segments: string[];
  /** Whether the original token anchored at a filesystem root. */
  absolute: boolean;
};

/**
 * Parse a chat file token. Returns null for `~`-prefixed home paths, empty
 * tokens, oversized tokens, and any token whose `..` walk leaves the start.
 */
export function parseChatRef(raw: string, options: ChatRefResolveOptions = {}): ParsedChatRef | null {
  return parseCleanRef(cleanRef(raw, options));
}

function parseCleanRef(value: string): ParsedChatRef | null {
  if (!value || value.length > MAX_REF_LENGTH) return null;
  if (value.startsWith("~")) return null;

  const posix = toPosix(value);
  const absolute =
    posix.startsWith("/") ||
    /^[a-z]:\//i.test(posix) ||
    posix.startsWith("//");

  const segments: string[] = [];
  for (const segment of posix.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  if (segments.length === 0) return null;
  return { segments, absolute };
}

/**
 * Product priority: the open project first, then session scratch, then
 * attachments. Inside the project the order is the group's own order, primary
 * first, so the folder the agent's tools default to answers before its siblings
 * — and the first root that answers still wins outright.
 */
function orderedRoots(roots: ChatRefRoots): ChatRefRootEntry[] {
  const list: ChatRefRootEntry[] = [];
  for (const root of roots.project ?? []) {
    const path = String(root?.path ?? "").trim();
    if (!path) continue;
    list.push({ kind: "workspace", path: resolve(path), projectRoot: root });
  }
  for (const kind of ["scratch", "attachments"] as const) {
    const value = roots[kind];
    if (typeof value !== "string" || !value.trim()) continue;
    list.push({ kind, path: resolve(value), ...(kind === "scratch" ? { sessionScratch: true } : {}) });
  }
  return list;
}

/**
 * The containment-only roots, in the same vocabulary as the searched ones.
 *
 * They answer absolute references and nothing else: the shorthand walk below
 * keeps searching `orderedRoots`, so a reference is never completed from
 * another session's store.
 */
function containmentEntries(roots: ChatRefRoots): ChatRefRootEntry[] {
  const list: ChatRefRootEntry[] = [];
  for (const root of roots.containment ?? []) {
    const path = String(root?.path ?? "").trim();
    if (!path) continue;
    list.push({ kind: root.kind, path: resolve(path) });
  }
  return list;
}

async function isRegularFile(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isFile();
  } catch {
    return false;
  }
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    return false;
  }
}

/** Root-relative POSIX path, or null when `absolute` is outside `rootPath` or equal to it. */
function relativeInside(rootPath: string, absolute: string): string | null {
  const rel = relative(rootPath, absolute);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return null;
  }
  return toPosix(rel);
}

/** Root-relative POSIX path (`""` when equal to `rootPath`), or null when outside. */
function relativeInsideOrSelf(rootPath: string, absolute: string): string | null {
  const rel = relative(rootPath, absolute);
  if (rel === "") return "";
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return null;
  }
  return toPosix(rel);
}

async function canonicalRoots(roots: ChatRefRootEntry[]): Promise<CanonicalChatRefRoot[]> {
  return Promise.all(roots.map(async (root) => {
    try {
      return { ...root, realPath: await realpath(root.path) };
    } catch {
      return { ...root, realPath: null };
    }
  }));
}

function couldShareVolume(target: string, roots: CanonicalChatRefRoot[]): boolean {
  if (process.platform !== "win32") return true;
  const volume = parse(target).root.toLowerCase();
  return roots.some((root) => [root.path, root.realPath].some(
    (path) => path && parse(path).root.toLowerCase() === volume,
  ));
}

async function canonicalPathOrMissingTail(path: string): Promise<string | null> {
  let ancestor = path;
  const tail: string[] = [];
  for (;;) {
    try {
      return resolve(await realpath(ancestor), ...tail);
    } catch {
      const parent = dirname(ancestor);
      if (parent === ancestor) return null;
      tail.unshift(basename(ancestor));
      ancestor = parent;
    }
  }
}

export async function isChatRefOutsideRoots(ref: string, roots: ChatRefRoots, options: ChatRefResolveOptions = {}): Promise<boolean> {
  const cleaned = cleanRef(ref, options);
  if (!parseCleanRef(cleaned)?.absolute) return false;
  if (!isAbsolute(cleaned)) return true;
  const absolutePath = resolve(cleaned);
  const rootList = await canonicalRoots([...orderedRoots(roots), ...containmentEntries(roots)]);
  if (!couldShareVolume(absolutePath, rootList)) return true;
  const targetPath = await canonicalPathOrMissingTail(absolutePath);
  if (!targetPath) return !rootList.some((root) => relativeInsideOrSelf(root.path, absolutePath) !== null);
  return !rootList.some((root) =>
    root.realPath && relativeInsideOrSelf(root.realPath, targetPath) !== null,
  );
}

/**
 * Complete an absolute reference that `isChatRefOutsideRoots` placed outside
 * every managed root (ADR 0339). It names that exact file (or, when
 * `allowDirectory` is true, that exact directory) or nothing: no same-name
 * file is ever looked up anywhere else. A reference that is not an exact
 * absolute path keeps reporting the access limit, since shorthand never
 * searches outside the roots.
 */
export async function resolveExternalChatRef(ref: string, options: ChatRefResolveOptions = {}): Promise<FsChatRefResolveResult> {
  const cleaned = cleanRef(ref, options);
  if (!parseCleanRef(cleaned)?.absolute || !isAbsolute(cleaned)) {
    return { match: null, reason: "outside-allowed-roots" };
  }
  const external = await resolveExternalPath(cleaned, {
    allowDirectory: options.allowDirectory === true,
  });
  if (external.kind === "file") {
    return {
      match: {
        root: "external",
        relativePath: basename(external.path),
        absolutePath: external.path,
        matchedBy: "exact-absolute",
      },
    };
  }
  if (external.kind === "directory") {
    return {
      match: {
        root: "external",
        relativePath: basename(external.path) || external.path,
        absolutePath: external.path,
        matchedBy: "exact-absolute",
        target: "directory",
      },
    };
  }
  return { match: null };
}

function segmentsOf(path: string): string[] {
  return toPosix(path).split("/").filter(Boolean);
}

function endsWithTail(fileSegments: readonly string[], tail: readonly string[]): boolean {
  if (fileSegments.length < tail.length) return false;
  const offset = fileSegments.length - tail.length;
  for (let index = 0; index < tail.length; index += 1) {
    if (!matchesSegment(fileSegments[offset + index], tail[index])) return false;
  }
  return true;
}

type PathListing = { files: string[]; complete: boolean };
const MAX_CHOICES = 12;

/** Hints never grant absolute-file access or weaken the clicked suffix. */
function evidencePaths(root: ChatRefRootEntry, evidence: ChatRefLookup["evidence"], tail: string[]) {
  const paths = new Set<string>();
  if (!Array.isArray(evidence) || evidence.length > 32 || root.kind === "attachments") return paths;
  for (const value of evidence) {
    if (typeof value !== "string" || value.length > MAX_REF_LENGTH || /[\p{Cc}]/u.test(value)) continue;
    const path = toPosix(value);
    if (path.split("/").some(segment => segment === "." || segment === "..")) continue;
    const parsed = parseCleanRef(path);
    if (!parsed) continue;
    const rel = parsed.absolute ? isAbsolute(path) && relativeInside(root.path, resolve(path))
      : root.projectRoot?.primary && parsed.segments.join("/");
    if (!rel || rel.includes(":")) continue;
    const segments = segmentsOf(rel);
    if (segments.some(isIgnoredName) || !endsWithTail(segments, tail)) continue;
    paths.add(rel);
  }
  return paths;
}

async function checkedCandidates(root: ChatRefRootEntry, paths: Iterable<string>, tail: string[]) {
  const matches: FsChatRefMatch[] = [];
  for (const relativePath of paths) {
    if (!(await isContainedRegularFile(root.path, relativePath))) continue;
    matches.push({
      root: root.kind, relativePath, absolutePath: join(root.path, relativePath),
      matchedBy: tail.length === 1 ? "basename" : "path-suffix",
      ...(root.sessionScratch ? { sessionScratch: true } : {}),
      ...(root.projectRoot ? { projectRoot: root.projectRoot } : {}),
    });
    if (matches.length >= MAX_CHOICES) break;
  }
  return matches;
}

async function isContainedRegularFile(root: string, relativePath: string): Promise<boolean> {
  const realPath = await resolveRealPathWithinRoot(root, relativePath);
  return realPath !== null && isRegularFile(realPath);
}

/**
 * The same containment contract as `isContainedRegularFile` for an exact
 * directory reference: the real path must stay inside the root, so a symlinked
 * or dangling directory never matches (issue #2113).
 */
async function isContainedDirectory(root: string, relativePath: string): Promise<boolean> {
  const realPath = await resolveRealPathWithinRoot(root, relativePath);
  if (realPath === null) return false;
  try {
    return (await stat(realPath)).isDirectory();
  } catch {
    return false;
  }
}

async function hasInvalidLinkAncestor(root: string, segments: readonly string[]): Promise<boolean> {
  for (let length = 1; length <= segments.length; length += 1) {
    const prefixSegments = segments.slice(0, length);
    try {
      if ((await lstat(join(root, ...prefixSegments))).isSymbolicLink()
        && !(await resolveRealPathWithinRoot(root, prefixSegments.join("/")))) return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Only ordinary missing paths can fall back to an indexed suffix match.
      if (code !== "ENOENT" && code !== "ENOTDIR") return true;
    }
  }
  return false;
}

/** Bounded walk for trees with no git index (session scratch, attachments). */
async function walkRootFiles(
  rootPath: string,
  budget: number,
): Promise<PathListing> {
  const files: string[] = [];
  const queue: string[] = [""];
  let complete = true;
  for (let next = 0; next < queue.length; next++) {
    const rel = queue[next]!;
    let dirents;
    try {
      dirents = await readdir(join(rootPath, rel), { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") complete = false;
      continue;
    }
    for (const dirent of dirents) {
      if (isIgnoredName(dirent.name)) continue;
      const childRel = rel ? `${rel}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) {
        queue.push(childRel);
      } else if (dirent.isFile()) {
        files.push(childRel);
      }
      if (files.length + queue.length > budget) return { files, complete: false };
    }
  }
  return { files, complete };
}

/** Only complete path segments count. A ranked fuzzy list cannot prove uniqueness. */
async function listRootFiles(root: ChatRefRootEntry, tail: string[], search: ChatRefLookup["search"]): Promise<PathListing> {
  const suffix = tail.join("/");
  const wanted = CASE_INSENSITIVE_FS ? suffix.toLowerCase() : suffix;
  const matches = (file: string) => {
    const name = CASE_INSENSITIVE_FS ? file.toLowerCase() : file;
    return name === wanted || name.endsWith(`/${wanted}`);
  };
  if (root.kind !== "workspace") {
    const listing = await walkRootFiles(root.path, search === "extended" ? 40_000 : MAX_ROOT_WALK_ENTRIES);
    return { files: listing.files.filter(matches), complete: listing.complete };
  }
  // Even a complete index can predate a move. An explicit retry must read the current tree.
  if (search === "extended") return extendedWorkspaceMatches(root.path, matches);
  const listing = await workspaceSearchListing(root.path, search === "snapshot");
  const files: string[] = [];
  for (const entry of listing.entries) {
    if (entry.kind === "file" && matches(entry.path)) files.push(entry.path);
  }
  return { files, complete: listing.complete };
}

/**
 * Resolve one chat file reference to the best existing file, or null when
 * nothing matches. Never throws: an unreadable root is simply not a match.
 * With `allowDirectory` an exact reference may name a real directory inside
 * the roots instead; the match then carries `target: "directory"`.
 */
export type ChatRefResolveOptions = ChatRefLookup & {
  /** The renderer already separated the composer sigil and any position. */
  literalPath?: boolean;
};

export async function resolveChatFileRef(
  ref: string,
  roots: ChatRefRoots,
  options: ChatRefResolveOptions = {},
): Promise<FsChatRefMatch | null> {
  return (await resolveChatFileRefResult(ref, roots, options)).match;
}

export async function resolveChatFileRefResult(
  ref: string, roots: ChatRefRoots, options: ChatRefResolveOptions = {},
): Promise<FsChatRefResolveResult> {
  const value = await resolveInRoots(ref, roots, options);
  if (value === null && options.suggestMoved === true && options.search !== "snapshot") {
    const alternatives = await movedProjectFiles(cleanRef(ref, options), roots, options.search);
    if (alternatives) return { match: null, alternatives };
  }
  return value && "match" in value ? value : { match: value };
}

/** A failed open can offer another location, never select it. Search only the
 * referenced project folder (the primary folder for relative references).
 * External paths, inaccessible files and broken links are not ordinary misses. */
async function movedProjectFiles(path: string, roots: ChatRefRoots, search: ChatRefLookup["search"]) {
  const parsed = parseCleanRef(path);
  if (!parsed || /[\p{Cc}]/u.test(path) || /[\\/]$/.test(path) || toPosix(path).split("/").includes("..")) return;
  if (parsed.absolute && !isAbsolute(path)) return;
  const project = orderedRoots(roots).filter(root => root.kind === "workspace");
  const root = parsed.absolute ? project.filter(r => relativeInside(r.path, resolve(path)))
    .sort((a, b) => b.path.length - a.path.length)[0] : project.find(r => r.projectRoot?.primary);
  if (!root) return;
  const rel = parsed.absolute ? relativeInside(root.path, resolve(path)) : parsed.segments.join("/");
  if (!rel || rel.includes(":") || /^attachments\//i.test(rel)) return;
  const parts = segmentsOf(rel);
  const name = parts.at(-1);
  if (!name || !/^[^.].*\.[^./]+$/u.test(name) || parts.some(isIgnoredName)) return;
  if (!parsed.absolute && parts.length < 2) return; // A bare name was already searched.
  try {
    await lstat(join(root.path, rel));
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return;
  }
  if (parsed.absolute && await hasInvalidLinkAncestor(root.path, parts)) return;
  const listing = await listRootFiles(root, [name], search);
  const paths = listing.files.filter(file => !segmentsOf(file).some(isIgnoredName)).slice(0, 64);
  return checkedCandidates(root, paths, [name]);
}

async function resolveInRoots(
  ref: string, roots: ChatRefRoots, options: ChatRefResolveOptions,
): Promise<FsChatRefMatch | FsChatRefResolveResult | null> {
  const cleaned = cleanRef(ref, options);
  const rootList = orderedRoots(roots);
  if (rootList.length === 0 && !(roots.containment ?? []).length) return null;

  // Explicit current-directory links (`.` / `./` / `.\`) resolve to the primary
  // workspace root (or session scratch in a temporary conversation), never to
  // the internal attachment blob store.
  if (options.allowDirectory && (cleaned === "." || cleaned === "./" || cleaned === ".\\")) {
    const primary =
      rootList.find((root) => root.kind === "workspace" && root.projectRoot?.primary)
      ?? rootList.find((root) => root.kind === "workspace")
      ?? rootList.find((root) => root.sessionScratch === true);
    if (primary && (await isDirectory(primary.path))) {
      return {
        root: primary.kind,
        relativePath: "",
        absolutePath: primary.path,
        matchedBy: "exact-relative",
        target: "directory",
        ...(primary.sessionScratch ? { sessionScratch: true } : {}),
        ...(primary.projectRoot ? { projectRoot: primary.projectRoot } : {}),
      };
    }
    return null;
  }

  const parsed = parseCleanRef(cleaned);
  if (!parsed) return null;

  const cleanedPosixRef = toPosix(cleaned);
  const isAttachmentRef = /^attachments(?:\/|$)/i.test(cleanedPosixRef);

  // Absolute references must not select an unrelated in-root file by suffix.
  if (parsed.absolute) {
    if (!isAbsolute(cleaned)) return null;
    const absolutePath = resolve(cleaned);
    // An absolute reference may also name a store the app reads but no shorthand
    // searches, such as an image another session generated.
    const canonicalRootList = await canonicalRoots([
      ...rootList,
      ...containmentEntries(roots),
    ]);
    if (!couldShareVolume(absolutePath, canonicalRootList)) return null;
    let targetPath: string;
    try {
      targetPath = await realpath(absolutePath);
    } catch {
      return null;
    }
    const regular = await isRegularFile(targetPath);
    if (!regular) {
      // An exact absolute directory inside a managed root (including the root
      // directory itself) resolves only when the caller asked for directories;
      // realpath has already collapsed any link, so root attribution cannot escape.
      if (!options.allowDirectory || !(await isDirectory(targetPath))) return null;
    }
    for (const root of canonicalRootList) {
      const relativePath = root.realPath
        ? (regular
            ? relativeInside(root.realPath, targetPath)
            : relativeInsideOrSelf(root.realPath, targetPath))
        : null;
      if (relativePath === null) continue;
      return {
        root: root.kind,
        relativePath,
        absolutePath,
        matchedBy: "exact-absolute",
        ...(regular ? {} : { target: "directory" as const }),
        ...(root.sessionScratch ? { sessionScratch: true } : {}),
        ...(root.projectRoot ? { projectRoot: root.projectRoot } : {}),
      };
    }
    return null;
  }

  // 2. A content-addressed attachment blob (`attachments/<sha256>`) is not a
  //    filesystem path: it names a stored blob by hash, and the files-tab
  //    contract spells it that way. Resolve it against the attachment root
  //    directly instead of searching for a path that cannot exist.
  if (isAttachmentRef) {
    if (!isAttachmentBlobRef(cleanedPosixRef)) return null;
    const attachmentsRoot = roots.attachments;
    if (!attachmentsRoot) return null;
    const blobHash = segmentsOf(cleanedPosixRef).at(-1);
    if (!blobHash || !ATTACHMENT_HASH_PATTERN.test(blobHash)) return null;
    const resolvedRoot = resolve(attachmentsRoot);
    const absolutePath = join(resolvedRoot, blobHash.toLowerCase());
    if (!absolutePath.startsWith(resolvedRoot + sep) && absolutePath !== resolvedRoot) {
      return null;
    }
    if (!(await isContainedRegularFile(resolvedRoot, blobHash.toLowerCase()))) return null;
    return {
      root: "attachments",
      relativePath: blobHash.toLowerCase(),
      absolutePath,
      matchedBy: "exact-relative",
    };
  }

  // 3. Roots in product priority order, and the first root that answers wins
  //    outright: the open project is searched to exhaustion before the session
  //    scratch store is considered at all. Inside one root the reference read
  //    as a path verbatim outranks a tail match.
  for (const root of rootList) {
    const absolutePath = join(root.path, ...parsed.segments);
    if (await isRegularFile(absolutePath)) {
      if (!(await isContainedRegularFile(root.path, parsed.segments.join("/")))) return { match: null, reason: "outside-allowed-roots" };
      return {
        root: root.kind,
        relativePath: parsed.segments.join("/"),
        absolutePath,
        matchedBy: "exact-relative",
        ...(root.sessionScratch ? { sessionScratch: true } : {}),
        ...(root.projectRoot ? { projectRoot: root.projectRoot } : {}),
      };
    }
    // An exact directory reference answers before the fuzzy walk, and only
    // when the caller asked for directories (issue #2113). The containment
    // check doubles as the dangling-link guard: a junction pointing outside
    // the root (or at nothing) resolves to null, never to the link path.
    if (
      options.allowDirectory
      && (await isContainedDirectory(root.path, parsed.segments.join("/")))
    ) {
      return {
        root: root.kind,
        relativePath: parsed.segments.join("/"),
        absolutePath,
        matchedBy: "exact-relative",
        target: "directory",
        ...(root.sessionScratch ? { sessionScratch: true } : {}),
        ...(root.projectRoot ? { projectRoot: root.projectRoot } : {}),
      };
    }
    if (await hasInvalidLinkAncestor(root.path, parsed.segments)) return { match: null, reason: "outside-allowed-roots" };
    const hints = evidencePaths(root, options.evidence, parsed.segments);
    const known = await checkedCandidates(root, hints, parsed.segments);
    if (known.length === 1) return known[0]!;
    if (known.length > 1) return { match: null, reason: "ambiguous", candidates: known };
    const listing = await listRootFiles(root, parsed.segments, options.search);
    const candidates = await checkedCandidates(root, listing.files, parsed.segments);
    if (!listing.complete) return { match: null, reason: "incomplete", candidates };
    if (candidates.length > 1) return { match: null, reason: "ambiguous", candidates };
    if (candidates.length === 1) return candidates[0]!;
  }

  return null;
}
