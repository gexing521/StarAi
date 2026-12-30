import { createHash } from "node:crypto";
import { join } from "node:path";
import { app, protocol, type CustomScheme, type WebContents } from "electron";
import { IPC } from "@pi-desktop/shared/protocol";
import { canvasResource, isCanvasApi } from "./infinite-canvas-resource";
import { CANVAS_ORIGIN, startCanvasCli, type CanvasOwner, type CanvasProcess, type CanvasTarget } from "./infinite-canvas-cli";
import { canvasMcp } from "./infinite-canvas-mcp";
import { consumeCanvasMedia } from "./infinite-canvas-media";

export const CANVAS_SCHEME_PRIVILEGES: CustomScheme = {
  scheme: "pi-canvas",
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
};

function scriptHash(script: string) {
  return `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
}

function documentResponse(html: string, service: CanvasProcess) {
  const url = service.url.replace("http:", "ws:");
  const bootstrap = `
    window.canvasSocket = Object.freeze(${JSON.stringify({ url, key: service.socketKey })});
    const observer = new MutationObserver(() => {
      if (!document.querySelector('#root button')) return;
      observer.disconnect();
      parent.postMessage('workbench-ready', '*');
    });
    observer.observe(document.getElementById('root'), { childList: true, subtree: true });
  `;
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
export async function serveCanvas(request: Request, service: CanvasProcess) {
  const url = new URL(request.url);
  const transfer = /^\/desktop-media\/([a-f0-9-]{36})$/.exec(url.pathname);
  if (transfer && request.method === "GET" && request.url === `${CANVAS_ORIGIN}${url.pathname}`) {
    if (request.headers.get("x-workbench-key") !== service.socketKey) return new Response(null, { status: 403 });
    return consumeCanvasMedia(transfer[1], service);
  }
  const file = request.method === "GET" ? canvasResource(request.url) : undefined;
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
  if (file?.file === "index.html" && response.ok) return documentResponse(await response.text(), service);
  const output = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox" });
  for (const key of ["content-type", "x-canvas-updated-at", "accept-ranges", "content-range", "content-length"]) {
    const value = response.headers.get(key);
    if (value) output.set(key, value);
  }
  if (file) output.set("content-type", file.type);
  return new Response(response.body, { status: response.status, headers: output });
}

export function installInfiniteCanvasProtocol(dataDir: string,
  resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources")) {
  let service: CanvasProcess | undefined;
  let target: CanvasTarget | null = null;
  let owner: CanvasOwner | null = null;
  let contents: WebContents | undefined;
  let serial = Promise.resolve();
  let disposed = false;
  function refresh() {
    const current = target;
    const web = contents;
    const visible = () => !!current && current === target && !!owner && !!web && !web.isDestroyed() &&
      web.mainFrame.frames.some(frame => frame.url.split(/[?#]/)[0] === `${CANVAS_ORIGIN}/canvas/${current.projectId}`);
    canvasMcp.present(service && owner && current && web ? { ...owner, ...current, service, visible } : undefined, owner?.sessionId);
  }
  function hide() {
    owner = null;
    refresh();
  }
  function detach() {
    hide();
    contents?.off("destroyed", detach);
    contents?.off("render-process-gone", detach);
    contents?.off("did-navigate", detach);
    contents = undefined;
  }
  async function stop() {
    const previous = service;
    service = undefined;
    target = null;
    refresh();
    await previous?.close();
  }
  function show(view: CanvasOwner | null, web: WebContents) {
    if (contents !== web) {
      detach();
      contents = web;
      web.once("destroyed", detach);
      web.once("render-process-gone", detach);
      web.once("did-navigate", detach);
    }
    hide();
    if (!view || disposed) return Promise.resolve(null);
    owner = view;
    canvasMcp.present(undefined, view.sessionId);
    const launch = serial.then(async () => {
      if (disposed || owner !== view) return null;
      if (service && service.projectPath !== view.projectPath) await stop();
      if (disposed || owner !== view) return null;
      service ??= await startCanvasCli({ resources, dataDir, projectPath: view.projectPath,
        onTarget(id, next) {
          if (service?.id !== id) return;
          if (target && next && target.clientId === next.clientId && target.projectId === next.projectId) return;
          target = next;
          refresh();
        },
        onExit(id) {
          if (service?.id !== id) return;
          service = undefined;
          target = null;
          refresh();
          if (contents && !contents.isDestroyed()) contents.send(IPC.event.workbenchStopped, id);
        },
      });
      if (disposed || owner !== view) return null;
      refresh();
      return service.id;
    });
    serial = launch.then(() => undefined, () => undefined);
    return launch;
  }
  protocol.handle(CANVAS_SCHEME_PRIVILEGES.scheme, async request => {
    if (!service || disposed) return new Response(null, { status: 503 });
    try { return await serveCanvas(request, service); }
    catch { return new Response(null, { status: 502 }); }
  });
  const dispose = async () => {
    disposed = true;
    detach();
    await serial;
    await stop();
  };
  activeView = show;
  return { show, dispose };
}

let activeView: ((view: CanvasOwner | null, web: WebContents) => Promise<string | null>) | undefined;
export function setCanvasView(input: unknown, web: WebContents) {
  if (!activeView) throw new Error("Canvas workspace unavailable");
  if (input === null) return activeView(null, web);
  const { sessionId, projectPath } = input as CanvasOwner;
  if ((sessionId !== null && (typeof sessionId !== "string" || !sessionId || /^(native-pi|remote):/.test(sessionId))) ||
    (projectPath !== null && (typeof projectPath !== "string" || !projectPath.trim() || projectPath.startsWith("remote-project:")))) {
    throw new Error("Invalid local canvas scope");
  }
  return activeView({ sessionId, projectPath }, web);
}
