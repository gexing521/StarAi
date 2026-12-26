import { app, BrowserWindow, protocol, session } from "electron";
import { createRequire } from "node:module";
import { join } from "node:path";
import { open, stat } from "node:fs/promises";
import assert from "node:assert/strict";
import { PluginPanelHost, applyPluginEgressPolicy, pluginSessionPartition } from "../../electron/main/plugin-panel-host";
import { GENERATED_MEDIA_SCHEME_PRIVILEGES } from "../../electron/main/star-ai-media-protocol";
import { PLUGIN_PANEL_EMBEDDED_ARGUMENT } from "../../electron/shared/plugin-panel-chrome";

// Exercise the shipped view, preload, panel identity check, egress policy and
// plugin read handler. The test host grants just two local files and no network.
async function checkFileManager(project, dir) {
  const pluginId = "pi.file-manager";
  const base = process.env.PI_FILE_MANAGER_FIXTURE;
  const workspace = { path: project, name: "Project" };
  const files = ["sound.wav", "clip one.mp4"];
  const partitions = session.fromPartition(pluginSessionPartition(pluginId));
  const blocked = [];
  applyPluginEgressPolicy(partitions, { pluginId, onBlockedRequest: event => blocked.push(event.url) });
  const plugin = createRequire(import.meta.url)(join(base, "main.js"));
  globalThis.pi = {
    workspace: { get: async () => workspace }, fs: {},
    plugin: { getDataPath: async () => join(dir, "plugin-data"), getSettings: async () => ({}), setSettings: async () => ({}) },
  };
  const reads = [];
  const panel = new PluginPanelHost(async (id, channel, args) => {
    assert.equal(id, pluginId);
    if (channel === "workspace.get") return workspace;
    if (channel === "app.getAppearance") return { base: "dark", locale: "en" };
    if (channel.startsWith("fm.")) return plugin.onPanelInvoke(channel, { ...args, workspacePath: project });
    assert.ok(files.includes(args?.path));
    const path = join(project, args.path);
    const info = await stat(path);
    if (channel === "fs.stat") return { size: info.size, mtimeMs: info.mtimeMs };
    assert.equal(channel, "fs.readRange");
    const { byteOffset, length } = args;
    assert.ok(length > 0 && length <= 256 * 1024);
    const handle = await open(path, "r");
    try {
      const data = new Uint8Array(length);
      const { bytesRead } = await handle.read(data, 0, length, byteOffset);
      reads.push({ path: args.path, byteOffset });
      return { bytes: data.subarray(0, bytesRead), totalSize: info.size };
    } finally {
      await handle.close();
    }
  });
  let owner;
  panel.addSenderResolver(id => id === owner ? pluginId : null);
  for (const file of files) {
    const win = new BrowserWindow({ show: false, width: 900, height: 700,
      webPreferences: { session: partitions, sandbox: true, contextIsolation: true, nodeIntegration: false,
        backgroundThrottling: false, preload: join(dir, "panel.cjs"), additionalArguments: [PLUGIN_PANEL_EMBEDDED_ARGUMENT] } });
    owner = win.webContents.id;
    win.webContents.on("console-message", event => console.log("File manager:", event.message?.slice(0, 180)));
    await win.loadFile(join(base, "views/index.html"), { query: { piViewOpen: file } });
    const result = await win.webContents.executeJavaScript(`(async () => {
      const until = async test => {
        const end = performance.now() + 7000;
        while (performance.now() < end) {
          if (test()) return;
          await new Promise(requestAnimationFrame);
        }
        const player = document.querySelector("audio,video");
        throw Error("File manager preview: " + [document.body.innerText.slice(0, 280), player?.error?.message, player?.readyState]);
      };
      const player = () => document.querySelector("audio,video");
      await until(() => player()?.src.startsWith("pi-media://file-manager/"));
      const media = player();
      media.muted = true;
      try {
        await media.play();
      } catch (error) {
        throw Error([error.name, error.message, media.error?.message, media.readyState, media.src].join(" "));
      }
      await until(() => media.currentTime > 0);
      media.pause();
      const target = media.tagName === "AUDIO" ? media.duration - 2 : 1.5;
      media.currentTime = target;
      await until(() => !media.seeking && Math.abs(media.currentTime - target) < 0.2 && media.readyState >= 2);
      return [media.tagName, media.duration, media.videoWidth];
    })()`, true).catch(error => {
      throw Error([file, String(error), JSON.stringify({ blocked, reads: reads.slice(0, 4) })].join(" "));
    });
    if (file.endsWith(".wav")) {
      assert.ok(result[0] === "AUDIO" && result[1] > 3000);
      assert.ok(reads.some(read => read.path === file && read.byteOffset > 500 * 1024 ** 2));
    } else {
      assert.ok(result[0] === "VIDEO" && result[2] === 96);
    }
    win.destroy();
  }
  assert.deepEqual(blocked, []);
  delete globalThis.pi;
  console.log("FILE_MANAGER_STREAM_OK");
}

const dir = import.meta.dirname;
app.setPath("userData", join(dir, "profile"));
protocol.registerSchemesAsPrivileged([GENERATED_MEDIA_SCHEME_PRIVILEGES]);
app.on("window-all-closed", () => {});
void app.whenReady().then(() => checkFileManager(join(dir, "project"), dir))
  .then(() => app.exit(0), error => { console.error(error); app.exit(1); });
