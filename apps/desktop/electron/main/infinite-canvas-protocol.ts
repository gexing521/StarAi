import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { app, protocol, type CustomScheme, type WebContents } from "electron";
import { IPC, type WorkbenchBinding, type WorkbenchTarget, type WorkbenchView } from "@pi-desktop/shared/protocol";
import type { SessionSummary } from "@pi-desktop/shared";
import { canvasResource, isCanvasApi } from "./infinite-canvas-resource";
import { CANVAS_ORIGIN, isCanvasId, startCanvasCli, type CanvasProcess } from "./infinite-canvas-cli";
import { canvasMcp } from "./infinite-canvas-mcp";
import { consumeCanvasMedia } from "./infinite-canvas-media";

export const CANVAS_SCHEME_PRIVILEGES: CustomScheme = {
  scheme: "pi-canvas",
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
};

function scriptHash(script: string) {
  return `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
}

type CanvasDocument = { clientId: string; autoOpen: false };

function documentResponse(html: string, service: CanvasProcess, document: CanvasDocument) {
  const url = service.url.replace("http:", "ws:");
  const bootstrap = `window.canvasSocket = Object.freeze(${JSON.stringify({ url, key: service.socketKey, ...document })});`;
  const theme = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  const sources = "'self' data: blob: https: http://127.0.0.1:* http://localhost:*";
  const policy = [
    "default-src 'none'", `script-src 'self' 'unsafe-eval' ${theme ? scriptHash(theme) : ""} ${scriptHash(bootstrap)}`,
    "worker-src 'self' blob:", "style-src 'self' 'unsafe-inline'", "font-src 'self' data:",
    `connect-src ${sources} ${url}`, `img-src ${sources}`, `media-src ${sources}`,
    "base-uri 'none'", "form-action 'none'", "frame-src 'none'",
  ].join("; ");
  return new Response(html.replace("</body>", `<script>${bootstrap}</script></body>`), { headers: {
    "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": policy,
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
  } });
}

/** No caller-supplied destinations, credentials, cookies, redirects or MCP requests. */
export async function serveCanvas(request: Request, service: CanvasProcess, document?: CanvasDocument) {
  const url = new URL(request.url);
  const transfer = /^\/desktop-media\/([a-f0-9-]{36})$/.exec(url.pathname);
  if (transfer && request.method === "GET" && request.url === `${CANVAS_ORIGIN}${url.pathname}`) {
    if (request.headers.get("x-workbench-key") !== service.socketKey) return new Response(null, { status: 403 });
    return consumeCanvasMedia(transfer[1], service);
  }
  const file = request.method === "GET" ? canvasResource(request.url) : undefined;
  if (file?.file === "index.html" && !document) return new Response(null, { status: 403 });
  const api = !file && isCanvasApi(url, request.method);
  if (!api && (!file || request.method !== "GET")) return new Response(null, { status: 404 });
  if (api && request.headers.get("x-workbench-key") !== service.socketKey) return new Response(null, { status: 403 });
  const headers = new Headers({ authorization: `Bearer ${service.token}` });
  for (const key of ["content-type", "x-canvas-client-id", "prefer", "range"]) {
    const value = request.headers.get(key);
    if (value) headers.set(key, value);
  }
  const path = file ? `/${file.file}` : `${url.pathname}${url.search}`;
  const response = await fetch(service.url + path, {
    headers, redirect: "error", signal: request.signal, method: request.method,
    ...(request.body && { body: request.body, duplex: "half" }),
  });
  if (file?.file === "index.html" && document && response.ok) return documentResponse(await response.text(), service, document);
  const output = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox" });
  for (const key of ["content-type", "x-canvas-updated-at", "accept-ranges", "content-range", "content-length"]) {
    const value = response.headers.get(key);
    if (value) output.set(key, value);
  }
  if (file) output.set("content-type", file.type);
  return new Response(response.body, { status: response.status, headers: output });
}

type Mount = {
  id: string;
  clientId?: string;
  projectId?: string;
  disconnected: boolean;
  target?: WorkbenchTarget;
};

export function installInfiniteCanvasProtocol(dataDir: string,
  resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources")) {
  let service: CanvasProcess | undefined;
  let mount: Mount | undefined;
  let owner: WorkbenchView | null = null;
  let contents: WebContents | undefined;
  let serial = Promise.resolve();
  let disposed = false;
  let hidden = false;

  function editorMounted(entry: Mount, projectId: string) {
    return contents && !contents.isDestroyed() && contents.mainFrame.frames.some(frame =>
      frame.name === entry.id && frame.url.split(/[?#]/)[0] === `${CANVAS_ORIGIN}/canvas/${projectId}`);
  }
  let bindingRevision = 0;
  function revoke() {
    bindingRevision++;
    canvasMcp.present();
  }
  function refresh() {
    const entry = mount;
    if (!entry || !service || !owner || !contents || contents.isDestroyed()) return;
    const canvasId = entry.clientId && entry.projectId && editorMounted(entry, entry.projectId) ? entry.projectId : null;
    if (entry.target?.canvasId === canvasId && entry.target.disconnected === entry.disconnected) return;
    revoke();
    entry.target = { entry: entry.id, canvasId, disconnected: entry.disconnected };
    contents.send(IPC.event.workbenchTarget, entry.target);
  }
  async function bind(request: WorkbenchBinding, web: WebContents, read: ReadOwner) {
    const entry = mount;
    const { sessionId, canvasId } = request;
    if (!entry || !owner || !service || web !== contents || entry.id !== request.entry ||
      entry.target?.canvasId !== canvasId || !entry.clientId || !editorMounted(entry, canvasId)) return false;
    if (sessionId === null) {
      revoke();
      return true;
    }
    if (hidden) return false;
    const resuming = canvasMcp.backgroundSession === sessionId;
    if (!resuming) revoke();
    const revision = bindingRevision;
    const { clientId } = entry;
    const visible = () => revision === bindingRevision && mount === entry && !!owner && entry.clientId === clientId &&
      entry.projectId === canvasId && !!editorMounted(entry, canvasId);
    const session = await read(sessionId);
    if (hidden || !visible() || !session || session.id !== sessionId || session.canvasId !== canvasId ||
      (session.projectPath ?? null) !== service.projectPath || session.mode !== "agent" || session.remoteWorkspace ||
      session.scheduledRun || session.worktree || (session.source && session.source !== "desktop") ||
      (session.sessionKind && session.sessionKind !== "direct") || session.capabilities?.canUseLocalTools === false) return false;
    if (resuming) return canvasMcp.resume(sessionId);
    return canvasMcp.connect({ sessionId, projectPath: service.projectPath, clientId, projectId: canvasId, service, visible });
  }
  function hide() {
    owner = null;
    revoke();
  }
  function detach() {
    hide();
    mount = undefined;
    contents?.off("did-navigate-in-page", refresh);
    contents?.off("destroyed", detach);
    contents?.off("render-process-gone", detach);
    contents?.off("did-navigate", detach);
    contents = undefined;
  }
  async function stop() {
    const previous = service;
    service = undefined;
    mount = undefined;
    await previous?.close();
  }
  function show(view: WorkbenchView | null, web: WebContents) {
    if (contents !== web) {
      detach();
      contents = web;
      web.once("destroyed", detach);
      web.once("render-process-gone", detach);
      web.once("did-navigate", detach);
      web.on("did-navigate-in-page", refresh);
    }
    hidden = !view;
    if (!view || disposed) {
      // Route changes leave the iframe mounted. Its exact client, board and
      // Host-authorized turn remain valid, but no new prompt may start here.
      if (!disposed && canvasMcp.background()) return Promise.resolve(null);
      hide();
      return Promise.resolve(null);
    }
    if (mount && owner?.projectPath === view.projectPath && canvasMcp.backgroundSession) {
      return Promise.resolve(mount.id);
    }
    revoke();
    owner = view;
    mount = undefined;
    const launch = serial.then(async () => {
      if (disposed || owner !== view) return null;
      if (service && service.projectPath !== view.projectPath) await stop();
      if (disposed || owner !== view) return null;
      service ??= await startCanvasCli({ resources, dataDir, projectPath: view.projectPath,
        onTarget(id, clientId, projectId, disconnected) {
          if (service?.id !== id || !mount || mount.clientId !== clientId) return;
          mount.projectId = projectId ?? undefined;
          mount.disconnected = disconnected;
          refresh();
        },
        onExit(id) {
          if (service?.id !== id) return;
          service = undefined;
          const stopped = mount;
          mount = undefined;
          if (!stopped) return;
          revoke();
          if (contents && !contents.isDestroyed()) contents.send(IPC.event.workbenchStopped, stopped.id);
        },
      });
      if (disposed || owner !== view) return null;
      mount = { id: randomUUID(), disconnected: false };
      return mount.id;
    });
    serial = launch.then(() => undefined, () => undefined);
    return launch;
  }
  protocol.handle(CANVAS_SCHEME_PRIVILEGES.scheme, async request => {
    if (!service || disposed) return new Response(null, { status: 503 });
    let document: CanvasDocument | undefined;
    if (request.method === "GET" && canvasResource(request.url)?.file === "index.html") {
      const url = new URL(request.url);
      const entry = url.searchParams.get("entry");
      if (!mount || (entry !== null ? entry !== mount.id : !mount.clientId)) return new Response(null, { status: 403 });
      // Full document navigations retire the previous socket even inside one iframe.
      mount.clientId = randomUUID();
      mount.projectId = undefined;
      mount.disconnected = false;
      refresh();
      document = { clientId: mount.clientId, autoOpen: false };
    }
    try { return await serveCanvas(request, service, document); }
    catch { return new Response(null, { status: 502 }); }
  });
  const dispose = async () => {
    disposed = true;
    detach();
    await serial;
    await stop();
  };
  activeView = show;
  activeBind = bind;
  return { show, dispose };
}

let activeView: ((view: WorkbenchView | null, web: WebContents) => Promise<string | null>) | undefined;
export function setCanvasView(input: unknown, web: WebContents) {
  if (!activeView) throw new Error("Canvas workspace unavailable");
  if (input === null) return activeView(null, web);
  const { projectPath } = input as WorkbenchView;
  if (projectPath !== null && (typeof projectPath !== "string" || !projectPath.trim() || projectPath.startsWith("remote-project:"))) {
    throw new Error("Invalid local canvas scope");
  }
  return activeView({ projectPath }, web);
}

type ReadOwner = (sessionId: string) => Promise<SessionSummary | null | undefined>;
let activeBind: ((request: WorkbenchBinding, web: WebContents, read: ReadOwner) => Promise<boolean>) | undefined;
export function bindCanvasSession(input: unknown, web: WebContents, read: ReadOwner) {
  const { entry, canvasId, sessionId } = (input ?? {}) as WorkbenchBinding;
  if (!activeBind || !isCanvasId(entry) || !isCanvasId(canvasId) || (sessionId !== null && !isCanvasId(sessionId))) {
    throw new Error("Invalid canvas session");
  }
  return activeBind({ entry, canvasId, sessionId }, web, read);
}
