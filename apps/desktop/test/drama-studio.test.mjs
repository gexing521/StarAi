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
    await bundle({ entryPoints: [join(desktop, "electron/main/infinite-canvas-protocol.ts")],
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
    await writeFile(join(temp, "main.cjs"), `
const { app, BrowserWindow, protocol, session } = require("electron");
const { CANVAS_SCHEME_PRIVILEGES, installInfiniteCanvasProtocol } = require("./canvas.cjs");
protocol.registerSchemesAsPrivileged([CANVAS_SCHEME_PRIVILEGES]);
const { join } = require("node:path");
app.commandLine.appendSwitch("force-prefers-reduced-motion");
app.setPath("userData", join(__dirname, "profile"));
app.whenReady().then(async () => {
  installInfiniteCanvasProtocol(${JSON.stringify(join(desktop, "resources"))});
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_, next) => next({cancel:true}));
  const win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true,
    webPreferences: { sandbox: true, backgroundThrottling: false } });
  const wc = win.webContents;
  wc.on('console-message', (e) => { if (e.level === 'error') console.error(e.message.slice(0, 340)); });
  await win.loadFile(join(__dirname, 'index.html'));
  await Promise.all([
    (${exerciseWorkbench.toString()})(wc),
    wc.executeJavaScript('window.studioTest').then(ok => { if (!ok) throw Error('Studio did not run'); }),
  ]);
}).then(() => app.exit(0), (error) => { console.error(error); app.exit(1); });`);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    await promisify(execFile)(resolveElectronBinary(root).electronBinary, [join(temp, "main.cjs")], { env, timeout: 40_000 });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
