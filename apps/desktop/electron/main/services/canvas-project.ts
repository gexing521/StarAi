import { createHash, randomUUID } from "node:crypto";
import { access, constants, lstat, mkdir, open, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { canvasImageDirectory, validCanvasDocument, type CanvasFileRequest, type CanvasFileResult, type CanvasOwner, type SessionSummary } from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";
import { starAiError } from "../star-ai-session";

export type CanvasHost = () => Pick<HostProcess, "call"> | null;

/** Never derive a file location from the renderer's path. It is only a stale-owner check. */
export async function canvasProject(getHost: CanvasHost, owner: CanvasOwner) {
  const host = getHost();
  const id = owner?.sessionId;
  const denied = () => starAiError("PERMISSION_DENIED", "Local canvas session required.");
  if (!host || typeof id !== "string" || !id || id.length > 256 || /^(remote|native-pi):/.test(id)) throw denied();
  const { session } = await host.call<{ session?: SessionSummary }>("session.get", { id, messageLimit: 1 });
  const caps = session?.capabilities;
  if (host !== getHost() || !session || session.id !== id || session.remoteWorkspace || session.worktree
    || (session.source && session.source !== "desktop") || (session.sessionKind && session.sessionKind !== "direct")
    || session.scheduledRun || session.mode !== "agent" || session.permissionMode !== "auto"
    || !session.projectPath || !isAbsolute(session.projectPath) || owner.projectPath !== session.projectPath
    || caps?.canPrompt === false || caps?.canUseLocalTools === false || caps?.canReadWorkspace === false || caps?.canConfigureModel === false) throw denied();
  const root = await realpath(session.projectPath);
  return { host, root, dir: join(root, canvasImageDirectory), async check() {
    const current = await canvasProject(getHost, owner);
    if (current.host !== host || current.root !== root) throw denied();
  } };
}

export async function checkCanvasDirectory(dir: string, create: boolean) {
  if (create) await mkdir(dir, { recursive: true });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(dir) !== dir) {
    throw starAiError("INVALID_ARGUMENT", "Invalid canvas directory.");
  }
  if (create) await access(dir, constants.W_OK);
}

export async function canvasReference(root: string, path: string) {
  const file = join(root, path);
  if (await realpath(file) !== file || !(await lstat(file)).isFile()) throw starAiError("INVALID_ARGUMENT", "Invalid reference.");
  return file;
}

const name = ".starai-board.json";
const maxBytes = 8 * 1024 * 1024;
const revision = (data: string) => createHash("sha256").update(data).digest("hex");
async function readDocument(dir: string): Promise<CanvasFileResult> {
  const path = join(dir, name);
  try {
    await checkCanvasDirectory(dir, false);
    const info = await lstat(path);
    if (!info.isFile() || info.size > maxBytes || info.nlink !== 1) throw new Error("Invalid canvas document");
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const data = await file.readFile("utf8");
      const document: unknown = JSON.parse(data);
      if (!validCanvasDocument(document)) throw new Error("Unknown canvas document");
      return { document, revision: revision(data) };
    } finally { await file.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { revision: null };
    throw error;
  }
}

export function canvasDocumentHandler(getHost: CanvasHost) {
  const writes = new Set<string>();
  return async (input: unknown): Promise<CanvasFileResult> => {
    const request = input as CanvasFileRequest;
    const { dir, check } = await canvasProject(getHost, request);
    if (request.document === undefined) return readDocument(dir);
    if (!validCanvasDocument(request.document)) throw starAiError("INVALID_ARGUMENT", "Invalid board.");
    const data = JSON.stringify(request.document);
    if (Buffer.byteLength(data) > maxBytes) throw starAiError("INVALID_ARGUMENT", "Board too large.");
    const conflict = () => starAiError("CANVAS_CONFLICT", "Reload the updated board before editing.");
    if (writes.has(dir)) throw conflict();
    writes.add(dir);
    const temp = join(dir, `${name}.${randomUUID()}.tmp`);
    try {
      await checkCanvasDirectory(dir, true);
      await writeFile(temp, data, { flag: "wx", mode: 0o600 });
      try {
        await check();
        if ((await readDocument(dir)).revision !== request.revision) throw conflict();
        await rename(temp, join(dir, name));
        return { revision: revision(data) };
      } catch (error) {
        await unlink(temp).catch(() => undefined);
        throw error;
      }
    } finally { writes.delete(dir); }
  };
}
