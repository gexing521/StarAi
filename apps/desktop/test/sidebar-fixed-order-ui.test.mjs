import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import tailwindcss from "@tailwindcss/vite";
import { build } from "vite";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

const root = repositoryRoot();
const desktop = join(root, "apps/desktop");
const run = promisify(execFile);

test("sidebar fixes order across activity, new rows, row drops and renderer restart", {
  skip: process.platform === "linux" && !process.env.DISPLAY && "Electron requires a display",
}, async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "starai-sidebar-order-"));
  try {
    await build({
      configFile: false,
      root: desktop,
      base: "./",
      logLevel: "error",
      plugins: [tailwindcss()],
      esbuild: { jsx: "automatic" },
      resolve: {
        alias: [
          { find: /^@pi-desktop\/shared$/, replacement: join(root, "packages/shared/src/index.ts") },
          { find: /^@pi-desktop\/i18n$/, replacement: join(root, "packages/i18n/src/index.ts") },
        ],
      },
      build: {
        outDir: temp,
        target: "esnext",
        cssCodeSplit: false,
        rollupOptions: {
          input: join(desktop, "test/fixtures/sidebar-fixed-order.tsx"),
          output: {
            format: "iife",
            inlineDynamicImports: true,
            entryFileNames: "sidebar.js",
            assetFileNames: "assets/[name][extname]",
          },
        },
      },
    });
    await writeFile(join(temp, "index.html"), `<!doctype html>
      <html lang="en" data-platform="${process.platform}"><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:">
      <link rel="stylesheet" href="assets/style.css"><div id="root"></div><script defer src="sidebar.js"></script>`);
    await writeFile(join(temp, "main.cjs"), String.raw`
const assert = require("node:assert/strict");
const { app, BrowserWindow } = require("electron");
const { join } = require("node:path");
app.setPath("userData", join(__dirname, "profile"));
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, width: 1040, height: 1400, useContentSize: true,
    webPreferences: { sandbox: true, backgroundThrottling: false },
  });
  const wc = win.webContents;
  const evaluate = (code) => wc.executeJavaScript(code);
  await win.loadFile(join(__dirname, "index.html"));
  await evaluate("window.sidebarProbe.then(() => true)");
  const probe = (code) => evaluate("window.sidebarProbe.then(async probe => { " + code + "; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); })");
  const order = () => evaluate("Array.from(document.querySelectorAll('[data-sidebar-project-group=\"/p\"] [data-sidebar-session-row]'), row => row.dataset.sidebarSessionRow)");
  const projects = () => evaluate("Array.from(document.querySelectorAll('[data-sidebar-project-group]'), row => row.dataset.sidebarProjectGroup)");
  assert.deepEqual(await order(), ["new", "old"]);
  assert.deepEqual(await projects(), ["/p", "/q"]);
  await probe("probe.activity()");
  assert.deepEqual(await order(), ["new", "old"]);
  assert.deepEqual(await projects(), ["/p", "/q"]);
  await probe("probe.add()");
  assert.deepEqual(await order(), ["newest", "new", "old"]);
  assert.deepEqual(await projects(), ["/new-project", "/p", "/q"]);
  await probe("probe.dragSession('old', 'newest')");
  assert.deepEqual(await order(), ["old", "newest", "new"]);
  await probe("probe.dragProject('/q', '/p')");
  assert.deepEqual(await projects(), ["/new-project", "/q", "/p"]);
  await probe("probe.activity()");
  assert.deepEqual(await order(), ["old", "newest", "new"]);
  assert.deepEqual(await projects(), ["/new-project", "/q", "/p"]);
  await win.loadFile(join(__dirname, "index.html"));
  await evaluate("window.sidebarProbe.then(() => true)");
  assert.deepEqual(await order(), ["old", "newest", "new"]);
  assert.deepEqual(await projects(), ["/new-project", "/q", "/p"]);
  console.log("Fixed ordering, insertions, DOM drag handlers, activity and restart passed");
}).then(() => app.exit(0), (error) => { console.error(error); app.exit(1); });
`);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout } = await run(resolveElectronBinary(root).electronBinary, [join(temp, "main.cjs")], {
      env, timeout: 30_000,
    });
    t.diagnostic(stdout.trim());
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
