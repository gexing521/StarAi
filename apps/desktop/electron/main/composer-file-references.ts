import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { ErrorCodes, type ComposerPastedFile } from "@pi-desktop/shared";
import { importComposerFiles, MAX_FILE_BYTES, mimeTypeForPath, selectImportableComposerImages } from "./composer-paste.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type FileReference = { version: 1; path: string; projectPath: string | null; sessionId: string; image?: true };

/** A local projectless session has its own grants. A remote session has none. */
export function composerReferenceProject(session: { projectPath?: string; remoteWorkspace?: unknown }): string | null | undefined {
  if (session.remoteWorkspace || session.projectPath?.startsWith("remote-project:")) return undefined;
  return session.projectPath || null;
}

async function referenceRoot(dataDir: string): Promise<string> {
  const data = await realpath(dataDir);
  const root = join(data, "composer-file-references");
  await mkdir(root, { recursive: true });
  if (await realpath(root) !== root) throw new Error("file reference directory was redirected");
  return root;
}

/** Called only with paths consumed from a sender-bound native selection. */
export async function referenceComposerFiles(
  dataDir: string,
  sessionId: string,
  projectPath: string | null,
  paths: string[],
): Promise<ComposerPastedFile[]> {
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) throw new Error("invalid session id");
  if (paths.length > 20) throw new Error("too many referenced files (maximum 20)");
  const project = projectPath === null ? null : await realpath(projectPath);
  const sources = await Promise.all(paths.map(async path => {
    if (!isAbsolute(path)) throw new Error("file reference path must be absolute");
    const canonical = await realpath(path);
    const info = await stat(canonical);
    if (!info.isFile()) throw new Error("selected path is not a file");
    return { path: canonical, size: info.size };
  }));
  const images = selectImportableComposerImages(sources);
  const root = await referenceRoot(dataDir);
  return Promise.all(sources.map(async ({ path, size }, index) => {
    const isImage = images[index];
    // Some screenshot tools put a disposable disk file on the clipboard.
    if (isImage && /(?:^|[\\/])(?:PixPin[\\/]Temp|Temp[\\/]PixPin)[\\/]/i.test(path)) {
      const [snapshot] = await importComposerFiles(dataDir, sessionId, [path]);
      return snapshot;
    }
    const localReference = randomUUID();
    const record: FileReference = { version: 1, path, projectPath: project, sessionId, ...(isImage ? { image: true } : {}) };
    await writeFile(join(root, `${localReference}.json`), JSON.stringify(record), { flag: "wx", mode: 0o600 });
    return { path, name: basename(path), kind: isImage ? "image" : "file", mimeType: mimeTypeForPath(path), size, localReference };
  }));
}

/** Remote sessions stage selected bytes because they cannot resolve local paths. */
export function pasteComposerClipboardFiles(
  dataDir: string,
  sessionId: string,
  projectPath: string | null | undefined,
  paths: string[],
): Promise<ComposerPastedFile[]> {
  return projectPath === undefined
    ? importComposerFiles(dataDir, sessionId, paths)
    : referenceComposerFiles(dataDir, sessionId, projectPath, paths);
}

/** Refresh metadata only; reading contents still belongs to normal tool admission. */
export async function resolveComposerFileReference(
  dataDir: string,
  projectPath: string | null | undefined,
  path: string,
  localReference: string,
  sessionId?: string,
): Promise<ComposerPastedFile> {
  if (!UUID.test(localReference) || projectPath === undefined) {
    throw Object.assign(new Error("local file reference is unavailable in this project"), { errorCode: ErrorCodes.PATH_OUTSIDE_WORKSPACE });
  }
  const root = await referenceRoot(dataDir);
  const recordPath = join(root, `${localReference}.json`);
  if (await realpath(recordPath) !== recordPath) throw new Error("file reference record was redirected");
  const record: FileReference = JSON.parse(await readFile(recordPath, "utf8"));
  const ownerMatches = projectPath === null
    ? record.projectPath === null && record.sessionId === sessionId
    : record.projectPath === await realpath(projectPath);
  if (record.version !== 1 || record.path !== path || !ownerMatches) {
    throw Object.assign(new Error("local file reference does not belong to this project"), { errorCode: ErrorCodes.PATH_OUTSIDE_WORKSPACE });
  }
  try {
    if (await realpath(path) !== path) throw new Error("referenced file was redirected");
    const info = await stat(path);
    if (!info.isFile()) throw new Error("referenced path is not a file");
    const kind = record.image && info.size <= MAX_FILE_BYTES ? "image" : "file";
    return { path, name: basename(path), kind, mimeType: mimeTypeForPath(path), size: info.size, localReference };
  } catch (cause) {
    throw Object.assign(new Error(`Referenced file is unavailable: ${path}`, { cause }), { errorCode: ErrorCodes.NOT_FOUND });
  }
}

/** Read a granted image through a checked handle, bounded even if the source grows. */
export async function readComposerSourceImage(file: ComposerPastedFile, limit: number): Promise<Buffer | null> {
  if (file.kind !== "image" || file.size > limit) return null;
  const handle = await open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    const current = await stat(file.path);
    if (!info.isFile() || info.dev !== current.dev || info.ino !== current.ino || await realpath(file.path) !== file.path) {
      throw new Error("referenced image was redirected");
    }
    if (info.size > limit) return null;
    const buffer = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) throw new Error("referenced image changed while reading");
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw new Error("referenced image changed while reading");
    return buffer;
  } finally {
    await handle.close();
  }
}
