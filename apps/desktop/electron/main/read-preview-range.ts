import { open, realpath, stat } from "node:fs/promises";
import { basename, relative } from "node:path";
import { documentFormat, type FsChatRefResolveResult, type FsImageDataUrlResult, type FsPreviewRequest, type FsPreviewResult } from "@pi-desktop/shared";
import { imageMimeFor, MAX_TEXT_BYTES, readOpenableImage, resolveRealOpenablePath } from "@pi-desktop/host-runtime";
import { resolveLocalPreviewFile, type DocumentScope } from "./read-local-document.ts";

const MAX_RANGE = 1024 * 1024;

/** Only the owning session may stream an oversized, generated raster from scratch. */
export async function readStoredImagePreview(
  ref: string, mimeType: string | undefined, stores: readonly string[],
  scratchRoot: () => Promise<string | null>, registerImage: (path: string, mime: string) => string,
): Promise<FsImageDataUrlResult> {
  const result = await readOpenableImage(ref, null, stores, mimeType);
  if (result.kind !== "tooLarge" || !/^generated-[\da-f-]{36}\.(png|jpg|webp)$/i.test(basename(ref))) return result;
  const scratch = await scratchRoot();
  const target = scratch && await resolveRealOpenablePath(ref, null, [scratch]);
  const mime = target && imageMimeFor(target);
  if (!target || !mime || mime !== imageMimeFor(ref)) return result;
  return { ...result, previewUrl: registerImage(target, mime), sourceMime: mime };
}

export async function withLargePreviewHint(result: FsChatRefResolveResult): Promise<FsChatRefResolveResult> {
  const match = result.match;
  if (match?.root !== "workspace" || match.target === "directory") return result;
  const info = await stat(match.absolutePath).catch(() => null);
  return info && info.size > MAX_TEXT_BYTES ? { ...result, match: { ...match, largePreview: true } } : result;
}

/** A version is only a consistency check. A page request repeats all path and session checks. */
export async function readPreviewRange(
  input: FsPreviewRequest,
  scope: DocumentScope,
  registerImage: (path: string, mime: string) => string,
): Promise<FsPreviewResult> {
  const { path, mimeType, sessionId, offset, length, revision } = input;
  if (typeof path !== "string" || !path.trim() || (sessionId !== undefined && typeof sessionId !== "string") ||
      sessionId?.startsWith("remote:") || await scope.remoteFileWorkspace(sessionId)) throw new Error("Local preview unavailable");
  const ref = path.trim();
  const target = await resolveLocalPreviewFile(ref, sessionId, scope);
  if (!target) throw new Error("Not an openable file");
  const before = await stat(target);
  if (!before.isFile()) throw new Error("Not an openable file");
  const file = await open(target, "r");
  try {
    const info = await file.stat();
    const { size } = info;
    if (!info.isFile() || !Number.isSafeInteger(size) || before.dev !== info.dev || before.ino !== info.ino ||
        relative(target, await realpath(target))) throw new Error("Preview file changed");
    const version = [info.dev, info.ino, size, info.mtimeMs, info.ctimeMs].join("/");
    const format = documentFormat(ref, mimeType);
    const document = format && format !== "md" && format !== "csv" && format !== "tsv";
    if (document && documentFormat(target, mimeType) !== format) throw new Error("Document type changed");
    const mime = imageMimeFor(ref, mimeType);
    if (mime && mime !== "image/svg+xml") {
      if (offset !== undefined || length !== undefined || revision !== undefined) throw new Error("Invalid image range");
      return { kind: "image", size, dataUrl: registerImage(target, mime) };
    }
    if (!document) {
      const probe = Buffer.alloc(Math.min(size, 8192));
      const result = await file.read(probe, 0, probe.byteLength, 0);
      if (probe.subarray(0, result.bytesRead).includes(0)) return { kind: "binary", size };
    }
    if (offset === undefined && length === undefined && revision === undefined) {
      return { kind: "paged", size, revision: version };
    }
    if (revision !== version) throw new Error("Preview file changed");
    if (typeof offset !== "number" || typeof length !== "number" || !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(length) || offset < 0 || length < 1 || length > MAX_RANGE || offset > size - length) {
      throw new Error("Invalid preview range");
    }
    const bytes = new Uint8Array(length);
    let cursor = 0;
    while (cursor < length) {
      const { bytesRead } = await file.read(bytes, cursor, length - cursor, offset + cursor);
      if (!bytesRead) throw new Error("Preview file changed");
      cursor += bytesRead;
    }
    const after = await file.stat();
    if (after.size !== size || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs) {
      throw new Error("Preview file changed");
    }
    return { kind: "chunk", bytes };
  } finally {
    await file.close();
  }
}
