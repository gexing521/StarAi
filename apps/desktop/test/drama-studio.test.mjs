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

test("sidebar opens the library, board-owned chats connect and the episode studio still isolates projects", {
  skip: process.platform === "linux" && !process.env.DISPLAY && "Electron requires a display",
}, async () => {
  const root = repositoryRoot();
  const desktop = join(root, "apps/desktop");
  const temp = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "drama-studio-"));
  try {
    await bundle({ stdin: { contents: `export * from './infinite-canvas-protocol.ts'; export * from './infinite-canvas-mcp.ts'; export * from './ipc/star-ai-ipc.ts';`,
      resolveDir: join(desktop, "electron/main") },
      define: { "import.meta.url": JSON.stringify(new URL("../electron/main/builtin-skills.ts", import.meta.url).href) },
      // Bundle the actual path resolver without pulling the ESM-only Agent sidecar into this CJS harness.
      alias: { "@pi-desktop/host-runtime": join(root, "packages/host-runtime/src/workspace-files.ts"),
        "@pi-desktop/agent-runtime": join(root, "packages/agent-runtime/src/image-generation/download.ts") },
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
if (process.isMainFrame) contextBridge.exposeInMainWorld("canvasBridge", {
  view: view => ipcRenderer.invoke("test-view", view),
  bind: request => ipcRenderer.invoke("test-bind", request),
  generate: (id, payload) => ipcRenderer.invoke("pi-desktop/starai/workbench-generate", { id, payload }),
  cancel: id => ipcRenderer.invoke("pi-desktop/starai/workbench-cancel", id),
  settled: id => ipcRenderer.invoke("pi-desktop/starai/workbench-settled", id),
  videoModels: () => ipcRenderer.invoke("pi-desktop/starai/studio-video-models", "profiles"),
  create: input => ipcRenderer.invoke("test-create", input),
  rename: (id, title) => ipcRenderer.invoke("test-rename", id, title),
  remove: id => ipcRenderer.invoke("test-delete", id),
  list: () => ipcRenderer.invoke("test-list"),
  on: (channel, listener) => {
    const onEvent = (_, value) => listener(value);
    ipcRenderer.on(channel, onEvent);
    return () => ipcRenderer.removeListener(channel, onEvent);
  },
});`);
    await writeFile(join(temp, "main.cjs"), `
const { app, BrowserWindow, nativeTheme, protocol, session, ipcMain } = require("electron");
const { CANVAS_SCHEME_PRIVILEGES, installInfiniteCanvasProtocol, setCanvasView, bindCanvasSession, canvasMcp, registerStarAiIpc } = require("./canvas.cjs");
protocol.registerSchemesAsPrivileged([CANVAS_SCHEME_PRIVILEGES]);
const { join } = require("node:path");
app.commandLine.appendSwitch("force-prefers-reduced-motion");
app.setPath("userData", join(__dirname, "profile"));
app.whenReady().then(async () => {
  nativeTheme.themeSource = "dark"; // StarAI starts light, independently of the OS.
  const canvas = installInfiniteCanvasProtocol(join(__dirname, "data"), ${JSON.stringify(join(desktop, "resources"))});
  const rows = new Map([["a", { id: "a", projectPath: "/a", mode: "agent" }]]);
  ipcMain.handle("test-view", (event, view) => setCanvasView(view, event.sender));
  let nextId = 1;
  ipcMain.handle("test-create", (_, input) => {
    if (!input.canvasId || input.mode !== "agent") throw Error("Ordinary chat creation from canvas");
    const row = { ...input, id: "board-chat-" + nextId++, messageCount: 0, updatedAt: new Date().toISOString() };
    rows.set(row.id, row);
    return { session: row };
  });
  ipcMain.handle("test-rename", (_, id, title) => {
    const row = rows.get(id);
    if (!row?.canvasId || !title.trim()) throw Error("Invalid rename");
    row.title = title;
    return { ok: true };
  });
  ipcMain.handle("test-delete", (_, id) => {
    if (!rows.get(id)?.canvasId) throw Error("Invalid deletion");
    return { ok: rows.delete(id) };
  });
  ipcMain.handle("test-list", () => ({ sessions: [...rows.values()].filter(row => row.canvasId) }));
  ipcMain.handle("test-bind", (event, input) => bindCanvasSession(input, event.sender, async id => rows.get(id)));
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_, next) => next({cancel:true}));
  const win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true,
    webPreferences: { sandbox: true, backgroundThrottling: false, preload: join(__dirname, "preload.cjs") } });
  const wc = win.webContents;
  const generation = { requests: [], submitted: [], aborted: [], dialogs: 0, results: Promise.withResolvers(),
    models: ["live-video", "minimax_h3_768p", "minimax-h3"] };
  require("electron").dialog.showMessageBox = async () => { generation.dialogs++; return { response: 0 }; };
  registerStarAiIpc({
    assertMainWindowSender: e => { if (e.sender !== wc) throw Error("Unexpected sender"); },
    handleWithEvent: (name, handle) => {
      if (/workbench-(generate|cancel|settled)$/.test(name) || name.endsWith("/studio-video-models")) ipcMain.handle(name, (event, input) => {
        if (name.endsWith("workbench-generate")) generation.requests.push({ id: input.id, kind: input.payload.kind, at: Date.now() });
        return handle(event, input);
      });
    },
  }, {
    studioAudio: async () => ({ check() {} }),
    videoModels: () => generation.models.map(model => ({ model, min_images: 0, max_images: 9, max_audio: 1, max_videos: 1,
      min_seconds: 2, max_seconds: 15, default_seconds: 6, resolutions: ["768p"], ratios: ["16:9"],
      prices: { "768p": 0.5 }, billing_mode: "per-second" })),
    studioMedia: {
      submit: async (form, signal) => {
        const kind = form.get("kind");
        if (kind === "video" && form.get("model") !== "live-video") throw Error("Wrong video model submitted");
        generation.submitted.push(kind);
        const aborted = () => generation.aborted.push(kind);
        signal.addEventListener("abort", aborted, { once: true });
        try {
          await generation.results.promise;
          signal.throwIfAborted();
          return Response.json({ success: true, data: { id: kind, status: "completed", result_urls: [kind] } });
        } finally {
          signal.removeEventListener("abort", aborted);
        }
      },
      download: path => new Response(path === "video" ? generation.video : Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")),
    },
  }, () => null);
  wc.on('console-message', (e) => { if (e.level === 'error') console.error(e.message.slice(0, 340)); });
  await win.loadFile(join(__dirname, 'index.html'));
  await Promise.all([
    (${exerciseWorkbench.toString()})(wc, canvasMcp, join(__dirname, "data", "scratch", "board-chat-1"), rows, generation),
    wc.executeJavaScript('window.studioTest').then(ok => { if (!ok) throw Error('Studio did not run'); }),
  ]);
  win.destroy();
  await canvas.dispose();
}).then(() => app.exit(0), (error) => { console.error(error); app.exit(1); });`);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    await promisify(execFile)(resolveElectronBinary(root).electronBinary, [join(temp, "main.cjs")], { env, timeout: 75_000 });
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 5 });
  }
});
