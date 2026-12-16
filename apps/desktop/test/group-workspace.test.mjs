import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import tailwindcss from "@tailwindcss/vite";
import { build } from "vite";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

test("create a group, reset its avatar and use the measured composer beside the inspector", {
  skip: process.platform === "linux" && !process.env.DISPLAY && "Electron requires a display",
}, async () => {
  const root = repositoryRoot();
  const desktop = join(root, "apps/desktop");
  const temp = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "group-workspace-"));
  try {
    await build({ configFile: false, root: desktop, base: "./", logLevel: "error",
      plugins: [tailwindcss()], esbuild: { jsx: "automatic" },
      build: { outDir: temp, minify: false, target: "esnext", cssCodeSplit: false, rollupOptions: {
        input: join(desktop, "test/fixtures/group-workspace.tsx"),
        output: { format: "iife", inlineDynamicImports: true, entryFileNames: "fixture.js", assetFileNames: "assets/[name][extname]" },
      } },
    });
    await writeFile(join(temp, "index.html"), `<!doctype html><html data-platform="darwin" data-theme="light"><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: pi-media:; font-src 'self' data:">
      <link rel="stylesheet" href="assets/style.css"><style>*{transition:none!important;animation:none!important}</style>
      <div id="root"></div><script defer src="fixture.js"></script>`);
    await writeFile(join(temp, "main.cjs"), `
const { app, BrowserWindow } = require("electron");
const { join } = require("node:path");
const assert = require("node:assert/strict");
app.setPath("userData", join(__dirname, "profile"));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1300, height: 780, useContentSize: true,
    webPreferences: { sandbox: true, backgroundThrottling: false } });
  const wc = win.webContents;
  wc.on('console-message', (e) => { if (e.level === 'error') console.error(e.message.slice(0, 280)); });
  await win.loadFile(join(__dirname, 'index.html'));
  await wc.executeJavaScript('window.groupWorkspace.then(() => true)');
  for (const width of [1300, 850]) {
    win.setContentSize(width, width === 850 ? 560 : 780);
    for (const platform of ['darwin', 'win32', 'linux']) for (const theme of ['light', 'dark']) {
      const x = await wc.executeJavaScript('window.groupWorkspace.then(inspect => inspect(' + JSON.stringify(platform) + ',' + JSON.stringify(theme) + ',' + (width === 850) + '))');
      assert.ok(x > 450 && x < width - 120, 'panel boundary ' + x);
      const bitmap = (await wc.capturePage({ x: x - 26, y: 24, width: 52, height: 1 })).toBitmap({ scaleFactor: 1 });
      assert.ok(bitmap.length >= 52 * 4);
      for (let i = 0; i < 3; i++) assert.ok(Math.abs(bitmap[4+i] - bitmap[bitmap.length - 8+i]) < 6, platform + ' ' + theme + ' header seam');
    }
  }
}).then(() => app.exit(0), (error) => { console.error(error); app.exit(1); });`);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    await promisify(execFile)(resolveElectronBinary(root).electronBinary, [join(temp, "main.cjs")], { env, timeout: 40_000 });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
