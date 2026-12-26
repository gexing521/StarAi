import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { Session, WebContents } from "electron";
import { GENERATED_MEDIA_SCHEME, resolvePreviewMediaMime } from "@pi-desktop/shared";
import { imageMimeFor } from "@pi-desktop/host-runtime";
import { mediaNotFound, previewStream } from "./preview-stream";

type Invoke = (channel: string, args?: Record<string, unknown>) => Promise<unknown>;
type Target = { senderId: number; respond: (request: Request) => Promise<Response> };
const partitions = new WeakMap<Session, Map<string, Target>>();
const watched = new WeakSet<WebContents>();
const prefix = `${GENERATED_MEDIA_SCHEME}://file-manager/`;

export function isFileManagerStream(pluginId: string, url: string) {
  return pluginId === "pi.file-manager" && url.startsWith(prefix) && /^[0-9a-f-]{36}$/.test(url.slice(prefix.length));
}

// Chromium snapshots the partition's scheme handlers when the page loads.
// Waiting for the first fm.read would leave that page unable to play a URL.
export function installFileManagerStreams(session: Session) {
  if (partitions.has(session)) return;
  const registry = new Map<string, Target>();
  session.protocol.handle(GENERATED_MEDIA_SCHEME, request => {
    const entry = registry.get(request.url);
    if (!entry || !["GET", "HEAD"].includes(request.method)) return mediaNotFound();
    return entry.respond(request);
  });
  partitions.set(session, registry);
}

function grant(sender: WebContents, target: Target) {
  const targets = partitions.get(sender.session);
  if (!targets || sender.isDestroyed()) throw new Error("File Manager preview unavailable");
  if (!watched.has(sender)) {
    const id = sender.id;
    watched.add(sender);
    sender.once("destroyed", () => {
      for (const [key, value] of targets) {
        if (value.senderId === id) targets.delete(key);
      }
    });
  }
  if (targets.size >= 64) targets.delete(targets.keys().next().value!);
  const url = prefix + randomUUID();
  targets.set(url, target);
  return url;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object";
}

/**
 * Older bundled views accept a URL in their existing dataUri field. Keep
 * their own path validation and the Host fs.read gate on every chunk. This
 * partition never registers the desktop's scratch or external-file handlers.
 */
export async function fileManagerPreview(
  sender: WebContents, result: unknown, payload: Record<string, unknown> | undefined, invoke: Invoke,
): Promise<unknown> {
  if (!record(result) || result.ok !== true || result.kind !== "tooLarge" || payload?.external ||
      typeof result.path !== "string" || isAbsolute(result.path) || result.path.split(/[\\/]/).includes("..") ||
      typeof result.size !== "number" || result.size <= 0 || !Number.isSafeInteger(result.size)) return result;
  const { path, size, mtimeMs } = result;
  const media = resolvePreviewMediaMime(path);
  const mime = media?.mimeType ?? imageMimeFor(path);
  if (!mime || mime === "image/svg+xml") return result;
  try {
    const workspace = await invoke("workspace.get");
    if (!record(workspace) || typeof workspace.path !== "string" || !isAbsolute(workspace.path) ||
        workspace.remote || (payload?.workspacePath && workspace.path !== payload.workspacePath)) return result;
    const current = async () => {
      if (sender.isDestroyed()) return false;
      const root = await invoke("workspace.get");
      return record(root) && !root.remote && root.path === workspace.path;
    };
    const matches = async () => {
      const info = await invoke("fs.stat", { path });
      return record(info) && info.size === size && info.mtimeMs === mtimeMs && await current();
    };
    if (!await matches()) return result;
    const dataUri = grant(sender, {
      senderId: sender.id,
      async respond(request) {
        if (!await matches().catch(() => false)) return mediaNotFound();
        return previewStream(request, size, mime, async (byteOffset, length) => {
          const part = await invoke("fs.readRange", { path, byteOffset, length });
          if (!record(part) || !(part.bytes instanceof Uint8Array) || part.totalSize !== size ||
              !await current()) throw new Error("File preview unavailable");
          return part.bytes;
        });
      },
    });
    return { ...result, kind: media ? "media" : "image", mime, dataUri };
  } catch {
    // Denial, an unavailable extension, or an older Host keeps the original fallback.
    return result;
  }
}
