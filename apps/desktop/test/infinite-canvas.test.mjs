import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extractFile, listPackage } from "@electron/asar";
import { join } from "node:path";
import test from "node:test";
import { canvasResource, isCanvasApi } from "../electron/main/infinite-canvas-resource.ts";

const desktop = join(import.meta.dirname, "..");
const origin = "pi-canvas://workbench";

test("the bundled workbench ships with every web asset reachable and SPA routes reloadable", async () => {
  const metadata = JSON.parse(await readFile(join(desktop, "package.json"), "utf8"));
  const name = "infinite-canvas.asar";
  assert.ok(metadata.build.extraResources.some(item => item.from === `resources/${name}` && item.to === name));
  assert.match(await readFile(join(desktop, "resources/licenses/infinite-canvas-MIT.txt"), "utf8"), /basketikun/);
  const archive = join(desktop, "resources", name);
  const files = listPackage(archive).map(path => path.replaceAll("\\", "/")).filter(path => path.includes("."));
  assert.ok(files.includes("/dist/index.mjs"), "The offline CLI must ship, not the web distribution");
  assert.ok(files.includes("/agent-instructions.md"));
  for (const os of ["darwin", "linux", "win32"]) for (const arch of ["arm64", "x64"]) {
    assert.ok((await readFile(join(desktop, `resources/canvas-lock/${os}-${arch}.node`))).length > 1024);
  }
  const html = extractFile(archive, "dist/ui/index.html").toString();
  const entry = /src="(\/assets\/index-[\w-]+\.js)"/.exec(html)?.[1];
  const assets = files.filter(path => path.startsWith("/dist/ui/")).map(path => path.slice(8));
  assert.ok(entry && assets.includes(entry));
  assert.ok(assets.includes("/logo.svg"));
  for (const path of assets) assert.equal(canvasResource(origin + path)?.file, path.slice(1), path);
  for (const path of ["/", "/canvas", "/canvas/first-A_B?mode=recent", "/assets", "/prompts", "/create/history"]) {
    assert.equal(canvasResource(origin + path)?.file, "index.html", path);
  }
  assert.equal(canvasResource(origin + entry).type, "text/javascript");
});

test("the canvas protocol is not a filesystem or arbitrary origin proxy", () => {
  for (const url of ["file:///index.html", "https://workbench/canvas", "pi-canvas://elsewhere/canvas",
    "pi-canvas://workbench:6789/canvas", "pi-canvas://user@workbench/canvas", "broken",
    ...["/private.json", "/assets/%2e%2e%2fprivate.js", "/assets/C:%5cfile.js", "/foo/bar.png", "/assets/x.js.map",
      "/assets/other/file.js", "/icons/missing.html", "/canvas/a/b", "/.env"].map(path => origin + path)]) {
    assert.equal(canvasResource(url), undefined, url);
  }
});

test("allow only guest storage and editor transport, never CLI administration or direct tool calls", () => {
  for (const path of ["/canvas/state", "/canvas/result", "/canvas/activate"]) {
    assert.ok(isCanvasApi(new URL(path, origin), "POST"));
    assert.ok(!isCanvasApi(new URL(path, origin), "GET"));
  }
  assert.ok(isCanvasApi(new URL("/api/storage/projects", origin), "GET"));
  assert.ok(isCanvasApi(new URL("/api/assets/image-1", origin), "PUT"));
  for (const path of ["/api/tools", "/mcp", "/config", "/api/plugins/install", "/api/network", "/api/channels", "/api/models",
    "/api/storage-inspection/open-folder", "https://workbench/api/storage/projects", "pi-canvas://other/api/storage/projects"]) {
    assert.ok(!isCanvasApi(new URL(path, origin), "POST"), path);
  }
});
