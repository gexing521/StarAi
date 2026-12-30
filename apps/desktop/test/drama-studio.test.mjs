import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import tailwindcss from "@tailwindcss/vite";
import { build as bundle } from "esbuild";
import { build } from "vite";
import { exerciseWorkbench } from "./fixtures/infinite-canvas.mjs";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

test("sidebar opens the bundled canvas directly and the separate episode studio still isolates projects", {
  skip: process.platform === "linux" && !process.env.DISPLAY && "Electron requires a display",
}, async () => {
  const root = repositoryRoot();
  const desktop = join(root, "apps/desktop");
  const temp = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "drama-studio-"));
  try {
    await bundle({ stdin: { contents: `export * from './infinite-canvas-protocol.ts'; export * from './infinite-canvas-mcp.ts';`,
      resolveDir: join(desktop, "electron/main") },
      // Bundle the actual path resolver without pulling the ESM-only Agent sidecar into this CJS harness.
      alias: { "@pi-desktop/host-runtime": join(root, "packages/host-runtime/src/workspace-files.ts") },
      outfile: join(temp, "canvas.cjs"), bundle: true, platform: "node", external: ["electron"] });
    await build({ configFile: false, root: desktop, base: "./", logLevel: "error",
      plugins: [tailwindcss()], esbuild: { jsx: "automatic" },
      build: { outDir: temp, minify: false, target: "esnext", cssCodeSplit: false, rollupOptions: {
        input: join(desktop, "test/fixtures/drama-studio.tsx"),
        output: { format: "iife", inlineDynamicImports: true, entryFileNames: "fixture.js", assetFileNames: "assets/[name][extname]" },
      } },
    });
    await writeFile(join(temp, "index.html"), `<!doctype html><html data-platform="darwin" data-theme="light"><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'self'; frame-src pi-canvas://workbench; style-src 'self' 'unsafe-inline'; img-src 'self' data: pi-media:; font-src 'self' data:; connect-src 'none'">
      <link rel="stylesheet" href="assets/style.css"><style>*{transition:none!important;animation:none!important}#root{height:100vh}</style>
      <div id="root"></div><script defer src="fixture.js"></script>`);
    await writeFile(join(temp, "preload.cjs"), `const { contextBridge, ipcRenderer } = require("electron");
if (process.isMainFrame) contextBridge.exposeInMainWorld("canvasView", view => ipcRenderer.invoke("test-view", view));`);
    await writeFile(join(temp, "main.cjs"), `
const { app, BrowserWindow, nativeTheme, protocol, session, ipcMain } = require("electron");
const { CANVAS_SCHEME_PRIVILEGES, installInfiniteCanvasProtocol, setCanvasView, canvasMcp } = require("./canvas.cjs");
protocol.registerSchemesAsPrivileged([CANVAS_SCHEME_PRIVILEGES]);
const { join } = require("node:path");
app.commandLine.appendSwitch("force-prefers-reduced-motion");
app.setPath("userData", join(__dirname, "profile"));
app.whenReady().then(async () => {
  nativeTheme.themeSource = "dark"; // StarAI starts light, independently of the OS.
  const canvas = installInfiniteCanvasProtocol(join(__dirname, "data"), ${JSON.stringify(join(desktop, "resources"))});
  const startup = new Map();
  ipcMain.handle("test-view", (event, view) => {
    const launch = setCanvasView(view, event.sender);
    if (view?.sessionId === "parallel" && !startup.has("parallel")) {
      if (canvasMcp.capture("a") || canvasMcp.capture("parallel")) throw Error("Retained stale target on switch");
      const prepare = canvasMcp.preparePrompt("parallel");
      if (!prepare) throw Error("No pending prompt during startup");
      startup.set("parallel", prepare("immediate", { projectPath: "/a", sidecarParams: {} }, __dirname, []));
    }
    return launch;
  });
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_, next) => next({cancel:true}));
  const win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true,
    webPreferences: { sandbox: true, backgroundThrottling: false, preload: join(__dirname, "preload.cjs") } });
  const wc = win.webContents;
  wc.on('console-message', (e) => { if (e.level === 'error') console.error(e.message.slice(0, 340)); });
  await win.loadFile(join(__dirname, 'index.html'));
  await Promise.all([
    (${exerciseWorkbench.toString()})(wc, canvasMcp, join(__dirname, "data", "scratch", "a"), startup),
    wc.executeJavaScript('window.studioTest').then(ok => { if (!ok) throw Error('Studio did not run'); }),
  ]);
  win.destroy();
  await canvas.dispose();
}).then(() => app.exit(0), (error) => { console.error(error); app.exit(1); });`);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    await promisify(execFile)(resolveElectronBinary(root).electronBinary, [join(temp, "main.cjs")], { env, timeout: 75_000 });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
