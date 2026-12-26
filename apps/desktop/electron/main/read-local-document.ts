import { open, stat } from "node:fs/promises";
import { documentFormat, type DocumentRead } from "@pi-desktop/shared";
import { isAttachmentBlobRef, MAX_TEXT_BYTES, resolveRealOpenablePath, resolveUserOpenablePath } from "@pi-desktop/host-runtime";

export type DocumentScope = {
  remoteFileWorkspace: (sessionId?: string) => Promise<unknown>;
  optionalWorkspaceRoot: (sessionId?: string) => Promise<string | null>;
  fsExtraRoots: (root: string | null) => Promise<string[]>;
  localFileStores: string[];
};

export async function resolveLocalPreviewFile(ref: string, sessionId: string | undefined, scope: DocumentScope) {
  let target = await resolveRealOpenablePath(ref, null, scope.localFileStores);
  if (!target && !isAttachmentBlobRef(ref)) {
    const root = await scope.optionalWorkspaceRoot(sessionId);
    target = await resolveUserOpenablePath(ref, root, await scope.fsExtraRoots(root));
  }
  return target;
}

// Desktop-only: never attach Office bytes to fs/read, MCP or plugin previews.
export async function readLocalDocument(
  { path, mimeType, sessionId }: { path?: string; mimeType?: string; sessionId?: string },
  scope: DocumentScope,
): Promise<DocumentRead> {
  if (typeof path !== "string" || (sessionId !== undefined && typeof sessionId !== "string")) {
    throw new Error("Invalid document request");
  }
  const ref = path.trim();
  const format = documentFormat(ref, mimeType);
  if (!format || format === "md" || sessionId?.startsWith("remote:") || await scope.remoteFileWorkspace(sessionId)) {
    throw new Error("Document preview unavailable");
  }
  const target = await resolveLocalPreviewFile(ref, sessionId, scope);
  if (!target || !(await stat(target)).isFile() || documentFormat(target, mimeType) !== format) {
    throw new Error("Not an openable document");
  }
  const file = await open(target, "r");
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Not a file");
    if (info.size > MAX_TEXT_BYTES) return { kind: "tooLarge", size: info.size };
    // Never let a concurrently growing file turn the stat cap into an unbounded read.
    const bytes = new Uint8Array(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error("Document changed during read");
      offset += bytesRead;
    }
    return { kind: "document", format, bytes, size: offset };
  } finally {
    await file.close();
  }
}
