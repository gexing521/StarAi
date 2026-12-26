import { app, BrowserWindow, dialog, ipcMain, protocol, session, shell } from "electron";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import assert from "node:assert/strict";
import { IPC } from "@pi-desktop/shared";
import { registerWorkspaceIpc } from "../../electron/main/ipc/workspace-ipc";

import { GENERATED_MEDIA_SCHEME_PRIVILEGES, installGeneratedMediaProtocol } from "../../electron/main/star-ai-media-protocol";
protocol.registerSchemesAsPrivileged([GENERATED_MEDIA_SCHEME_PRIVILEGES]);

const dataDir = import.meta.dirname;
const scratch = join(dataDir, "scratch", "temporary");
const project = join(dataDir, "project");
const external = join(dataDir, "报告.docx");
const calls = [];
const handoffs = [];
const network = [];
const host = { async call(method, input) {
  if (method === "session.get") return { session: { id: input.id, projectPath: input.id === "project" ? project : undefined } };
  if (method === "session.getScratchPath") return { path: scratch };
  throw Error("Unexpected host call " + method);
} };

async function run() {
  console.log("Starting document probe");
  app.setPath("userData", join(dataDir, "profile"));
  await app.whenReady();
  console.log("Electron ready");
  installGeneratedMediaProtocol(dataDir);
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] }, (details, callback) => {
    network.push(details.url);
    callback({ cancel: true });
  });
  shell.openPath = async (target) => { handoffs.push(basename(target)); return ""; };
  const win = new BrowserWindow({ show: false, width: 420, height: 720,
    webPreferences: { preload: join(dataDir, "preload.cjs"), sandbox: true, contextIsolation: true,
      nodeIntegration: false, backgroundThrottling: false } });
  const allowed = new Set([IPC.invoke.fsResolveRef, IPC.invoke.fsReadDocument, IPC.invoke.fsRead, IPC.invoke.fsOpen,
    IPC.invoke.fsList, IPC.invoke.fsReadImageDataUrl, IPC.invoke.fsReadMediaUrl, IPC.invoke.fsReadPreviewRange, IPC.invoke.fsSaveAs]);
  const original = join(scratch, "generated-6dfeef67-cbfb-4f0d-915a-aa777ea45432.png");
  const saved = join(dataDir, "saved-uhd.png");
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: saved });
  const copied = Promise.withResolvers();
  const slow = Promise.withResolvers();
  const gate = Promise.withResolvers();
  function install(channel, handler) {
    if (!allowed.has(channel)) return;
    ipcMain.handle(channel, async (event, input) => {
      calls.push(channel);
      try {
        const data = await handler(event, input);
        if (channel === IPC.invoke.fsSaveAs) copied.resolve();
        if (channel === IPC.invoke.fsReadDocument && input.path.endsWith("slow.docx")) {
          slow.resolve();
          await gate.promise;
        }
        return { ok: true, data };
      } catch (error) {
        console.error(channel, error.message);
        return { ok: false, error: { message: error.message } };
      }
    });
  }
  registerWorkspaceIpc({ dataDir, getMainWindow: () => win, getHost: () => host, getSidecar: () => null, stripWinLongPrefix: (path) => path,
    registrar: {
      ipcMain,
      handleWithEvent: install,
      handle: (channel, handler) => install(channel, (_, input) => handler(input)),
      assertMainWindowSender: (event) => assert.equal(event.sender, win.webContents),
    },
  });
  win.webContents.on("console-message", (event) => console.log(event.message?.slice(0, 400)));
  win.webContents.on("preload-error", (_, _path, error) => console.error(error));
  console.log("IPC ready");
  await win.loadFile(join(dataDir, "renderer", "index.html"));
  console.log("Renderer loaded");
  await win.webContents.executeJavaScript(`window.probe(${JSON.stringify({ external, scratch, project })})`);
  await slow.promise;
  gate.resolve();
  const result = await win.webContents.executeJavaScript("window.finishProbe()");
  assert.equal(result, "project.docx");
  assert.deepEqual(handoffs, ["报告.docx", "broken.docx"]);
  await win.webContents.executeJavaScript(`window.probeMedia(${JSON.stringify(project)})`, true);
  await win.webContents.executeJavaScript(`window.probeUhd(${JSON.stringify(original)})`, true);
  await copied.promise;
  assert.ok((await readFile(saved)).equals(await readFile(original)));
  await win.webContents.executeJavaScript("window.probeRecovery()", true);
  assert.ok(calls.includes(IPC.invoke.fsReadMediaUrl));
  assert.ok(calls.includes(IPC.invoke.fsReadPreviewRange));
  assert.deepEqual(network, []);
  console.log("DOCUMENT_PROBE_OK");
  app.exit(0);
}

// A top-level await would prevent Electron from finishing module loading and emitting ready.
void run().catch((error) => {
  console.error(error, [...new Set(calls)]);
  app.exit(1);
});
