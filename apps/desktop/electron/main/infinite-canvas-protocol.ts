import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { app, protocol, type CustomScheme, type WebContents } from "electron";
import { IPC, type WorkbenchView } from "@pi-desktop/shared/protocol";
import { canvasBookmarks } from "./infinite-canvas-bookmarks";
import { canvasResource, isCanvasApi } from "./infinite-canvas-resource";
import { CANVAS_ORIGIN, startCanvasCli, type CanvasProcess } from "./infinite-canvas-cli";
import { canvasMcp } from "./infinite-canvas-mcp";
import { consumeCanvasMedia } from "./infinite-canvas-media";

export const CANVAS_SCHEME_PRIVILEGES: CustomScheme = {
  scheme: "pi-canvas",
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
};

function scriptHash(script: string) {
  return `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
}

type CanvasDocument = { clientId: string; resumeId?: string; autoOpen: boolean };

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
  owner: WorkbenchView;
  clientId?: string;
  resumeId?: string;
  projectId?: string;
  opening: boolean;
};

export function installInfiniteCanvasProtocol(dataDir: string,
  resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources")) {
  let service: CanvasProcess | undefined;
  const bookmarks = canvasBookmarks(dataDir);
  let mount: Mount | undefined;
  let owner: WorkbenchView | null = null;
  let contents: WebContents | undefined;
  let serial = Promise.resolve();
  let disposed = false;

  function editorVisible(entry: Mount, projectId: string) {
    return contents && !contents.isDestroyed() && contents.mainFrame.frames.some(frame =>
      frame.name === entry.id && frame.url.split(/[?#]/)[0] === `${CANVAS_ORIGIN}/canvas/${projectId}`);
  }
  function refresh() {
    const entry = mount;
    if (!entry || !service || !owner || entry.owner !== owner) return;
    const { clientId, projectId } = entry;
    if (!clientId || !projectId || !editorVisible(entry, projectId)) {
      if (!entry.opening) canvasMcp.present(undefined, owner.sessionId);
      return;
    }
    entry.opening = false;
    if (entry.resumeId !== projectId) {
      entry.resumeId = projectId;
      bookmarks.save(owner, projectId);
    }
    const visible = () => mount === entry && owner === entry.owner && entry.clientId === clientId &&
      entry.projectId === projectId && !!editorVisible(entry, projectId);
    canvasMcp.present({ ...owner, clientId, projectId, service, visible });
  }
  function hide() {
    owner = null;
    canvasMcp.present();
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
    if (!view || disposed) {
      hide();
      return Promise.resolve(null);
    }
    const last = mount;
    const adopting = view.adoptDraft && view.sessionId && last?.owner.draft && owner === last.owner;
    owner = view;
    canvasMcp.beginOpening(view.sessionId);
    // Only a draft materializing in place can hand an editor to a different chat.
    if (last && last.owner.projectPath === view.projectPath && (adopting ||
      (last.owner.sessionId === view.sessionId && last.owner.draft === view.draft &&
        (last.opening || (last.projectId && editorVisible(last, last.projectId)))))) {
      last.owner = view;
      if (adopting && last.resumeId) bookmarks.save(view, last.resumeId);
      refresh();
      return Promise.resolve(last.id);
    }
    mount = undefined;
    const draftId = last?.owner.draft && view.draft && last.owner.projectPath === view.projectPath ? last.resumeId : undefined;
    const launch = serial.then(async () => {
      if (disposed || owner !== view) return null;
      if (service && service.projectPath !== view.projectPath) await stop();
      if (disposed || owner !== view) return null;
      service ??= await startCanvasCli({ resources, dataDir, projectPath: view.projectPath,
        onTarget(id, clientId, projectId, disconnected) {
          if (service?.id !== id || !mount || mount.clientId !== clientId) return;
          mount.projectId = projectId ?? undefined;
          // The bridge normally publishes an empty snapshot during hydration.
          if (disconnected) mount.opening = false;
          refresh();
        },
        onExit(id) {
          if (service?.id !== id) return;
          service = undefined;
          const stopped = mount;
          mount = undefined;
          if (!stopped) return;
          canvasMcp.present(undefined, owner?.sessionId);
          if (contents && !contents.isDestroyed()) contents.send(IPC.event.workbenchStopped, stopped.id);
        },
      });
      if (disposed || owner !== view) return null;
      const resumeId = draftId ?? await bookmarks.read(view);
      if (!service || disposed || owner !== view) return null;
      mount = { id: randomUUID(), owner: view, resumeId, opening: true };
      return mount.id;
    }).catch(error => {
      if (owner === view) canvasMcp.present(undefined, view.sessionId);
      throw error;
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
      const autoOpen = entry !== null;
      if (!mount || (autoOpen ? entry !== mount.id : !mount.clientId)) return new Response(null, { status: 403 });
      // Full document navigations retire the previous socket even inside one iframe.
      mount.clientId = randomUUID();
      mount.projectId = undefined;
      if (!autoOpen) mount.opening = false;
      refresh();
      document = { clientId: mount.clientId, resumeId: mount.resumeId, autoOpen };
    }
    try { return await serveCanvas(request, service, document); }
    catch { return new Response(null, { status: 502 }); }
  });
  const dispose = async () => {
    disposed = true;
    detach();
    await serial;
    await Promise.all([stop(), bookmarks.flush()]);
  };
  activeView = show;
  return { show, dispose };
}

let activeView: ((view: WorkbenchView | null, web: WebContents) => Promise<string | null>) | undefined;
export function setCanvasView(input: unknown, web: WebContents) {
  if (!activeView) throw new Error("Canvas workspace unavailable");
  if (input === null) return activeView(null, web);
  const { sessionId, projectPath, draft, adoptDraft } = input as WorkbenchView;
  if ((draft !== undefined && (draft !== true || sessionId !== null)) ||
    (adoptDraft !== undefined && (adoptDraft !== true || !sessionId))) throw new Error("Invalid canvas draft scope");
  if ((sessionId !== null && (typeof sessionId !== "string" || !sessionId || /^(native-pi|remote):/.test(sessionId))) ||
    (projectPath !== null && (typeof projectPath !== "string" || !projectPath.trim() || projectPath.startsWith("remote-project:")))) {
    throw new Error("Invalid local canvas scope");
  }
  return activeView({ sessionId, projectPath, draft, adoptDraft }, web);
}
