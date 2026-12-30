const routes = /^\/(?:index\.html|canvas(?:\/[\w-]+)?|create(?:\/history)?|assets|prompts|extensions\/[\w.:-]+)?$/;
const assets = /^\/(?:config\.js|plugin-files-sw\.js|logo\.svg|(?:assets|agents|icons|sponsors)\/[\w-][\w.-]*\.(?:js|css|svg|png|jpg|txt))$/;
const contentTypes: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript",
  css: "text/css",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  txt: "text/plain; charset=utf-8",
};

/** Only web routes and single-level distribution assets, never workspace paths. */
export function canvasResource(url: string) {
  const target = URL.parse(url);
  if (!target || target.protocol !== "pi-canvas:" || target.host !== "workbench" || target.username || target.password) return;
  const path = target.pathname;
  const file = routes.test(path) ? "index.html" : assets.test(path) ? path.slice(1) : undefined;
  if (file) return { file, type: contentTypes[file.slice(file.lastIndexOf(".") + 1)] };
}

/** A CLI data route, never its MCP, network, shell, model or plugin admin endpoints. */
export function isCanvasApi(url: URL, method: string) {
  if (url.protocol !== "pi-canvas:" || url.host !== "workbench" || url.username || url.password) return false;
  const path = url.pathname;
  if (/^\/canvas\/(state|activate|result)$/.test(path)) return method === "POST";
  if (path === "/api/archive/install" || path === "/api/storage-inspection/cleanup") return method === "POST";
  if (/^\/api\/storage-inspection(?:\/|$)/.test(path)) return method === "GET";
  if (path === "/api/workspace-config") return ["GET", "PUT", "PATCH"].includes(method);
  return /^\/api\/(storage|assets)\//.test(path) && ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method);
}
