import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { app, protocol, type CustomScheme } from "electron";
import { canvasResource } from "./infinite-canvas-resource";

export const CANVAS_SCHEME_PRIVILEGES: CustomScheme = {
  scheme: "pi-canvas",
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, allowServiceWorkers: true },
};

const onReady = `
  const observer = new MutationObserver(() => {
    if (!document.querySelector('#root button')) return;
    observer.disconnect();
    parent.postMessage('workbench-ready', '*');
  });
  observer.observe(document.getElementById('root'), { childList: true, subtree: true });
`;

function scriptHash(script: string) {
  return `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
}
// Only the isolated web app runs the upstream channel scripts (new Function).
// Hash its bundled inline theme bootstrap rather than allowing arbitrary inline JS.
function workbenchPolicy(html: string) {
  const theme = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  const hash = theme ? scriptHash(theme) : "";
  const sources = "'self' data: blob: https: http://127.0.0.1:* http://localhost:*";
  return [
    "default-src 'none'", `script-src 'self' 'unsafe-eval' ${hash} ${scriptHash(onReady)}`, "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'", "font-src 'self' data:",
    `connect-src ${sources}`, `img-src ${sources}`, `media-src ${sources}`,
    "base-uri 'none'", "form-action 'none'", "frame-src 'none'",
  ].join("; ");
}

/** Read-only web build. Never serve the host renderer, preload, or an arbitrary local file. */
export function installInfiniteCanvasProtocol(resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "resources")) {
  const archive = join(resources, "infinite-canvas.asar");
  protocol.handle(CANVAS_SCHEME_PRIVILEGES.scheme, async request => {
    if (request.method !== "GET") return new Response(null, { status: 405 });
    const resource = canvasResource(request.url);
    if (!resource) return new Response(null, { status: 404 });
    try {
      const bytes = await readFile(join(archive, resource.file));
      const headers = new Headers({
        "Content-Type": resource.type,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store",
      });
      if (resource.file === "index.html") {
        const html = bytes.toString();
        headers.set("Content-Security-Policy", workbenchPolicy(html));
        return new Response(html.replace("</body>", `<script>${onReady}</script></body>`), { headers });
      }
      return new Response(new Uint8Array(bytes), { headers });
    } catch {
      console.warn("Infinite Canvas resource unavailable:", resource.file);
      return new Response(null, { status: 404 });
    }
  });
}
