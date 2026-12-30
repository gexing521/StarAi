import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extractFile, listPackage } from "@electron/asar";
import { join } from "node:path";
import test from "node:test";
import { canvasResource } from "../electron/main/infinite-canvas-resource.ts";

const desktop = join(import.meta.dirname, "..");
const origin = "pi-canvas://workbench";

test("the bundled workbench ships with every web asset reachable and SPA routes reloadable", async () => {
  const metadata = JSON.parse(await readFile(join(desktop, "package.json"), "utf8"));
  const name = "infinite-canvas.asar";
  assert.ok(metadata.build.extraResources.some(item => item.from === `resources/${name}` && item.to === name));
  assert.match(await readFile(join(desktop, "resources/licenses/infinite-canvas-MIT.txt"), "utf8"), /basketikun/);
  const archive = join(desktop, "resources", name);
  const files = listPackage(archive).map(path => path.replaceAll("\\", "/")).filter(path => path.includes("."));
  const html = extractFile(archive, "index.html").toString();
  const entry = /src="(\/assets\/index-[\w-]+\.js)"/.exec(html)?.[1];
  assert.ok(entry && files.includes(entry));
  assert.ok(files.includes("/logo.svg") && files.includes("/plugin-files-sw.js"));
  for (const path of files) assert.equal(canvasResource(origin + path)?.file, path.slice(1), path);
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
