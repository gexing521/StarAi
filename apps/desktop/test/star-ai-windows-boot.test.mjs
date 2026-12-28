import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

// Exercise the packaged entry through policy, retry, distribution selection and
// NSIS handoff. No network, installer process or real Electron profile is used.
test("Windows boot retries in-app, then lets NSIS own silent restart", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "starai-win-gate-"));
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const installs = [], dialogs = [], pages = [];
  let checks = 0, downloads = 0, quits = 0, boots = 0;
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true, getPath: () => dir, getAppPath: () => dir, getVersion: () => "0.0.19",
    getName: () => "StarAI", getLocale: () => "en", whenReady: async () => {}, quit: () => { quits++; },
  });
  class NsisUpdater extends EventEmitter {
    async checkForUpdates() {
      assert.equal(this.autoDownload, false);
      assert.equal(this.allowPrerelease, false);
      const version = ["0.0.20", "0.0.22-beta.1", "0.0.22"][checks++];
      return { isUpdateAvailable: true, updateInfo: { version } };
    }
    async downloadUpdate() {
      downloads++;
      this.emit("update-downloaded", { version: "0.0.22" });
      return ["StarAI-Setup.exe"];
    }
    quitAndInstall(...args) { installs.push(args); }
  }
  globalThis.winGate = {
    app, NsisUpdater, BrowserWindow: { getAllWindows: () => [] }, powerMonitor: new EventEmitter(),
    shell: { async openExternal(url) { pages.push(url); } }, boot: () => { boots++; },
    dialog: { async showMessageBox(box) {
      dialogs.push(box);
      return { response: dialogs.length <= 2 ? 0 : box.cancelId };
    } },
  };
  const stubs = {
    electron: "export const {app, BrowserWindow, powerMonitor, shell, dialog} = globalThis.winGate;",
    "electron-updater": "export default { BaseUpdater: class {}, NsisUpdater: globalThis.winGate.NsisUpdater };",
    "./storage/bootstrap": "export async function prepareStorage() {}",
    "./installation": "export const defaultDataDir = '', hasSingleInstanceLock = true, singleInstanceRequired = true;",
    "./plugin-schemes": "export function registerPluginSchemes() {}",
    "./index": "globalThis.winGate.boot();",
  };
  const hooks = registerHooks({ resolve(id, context, next) {
    if (Object.hasOwn(stubs, id)) return { url: `data:text/javascript,${encodeURIComponent(stubs[id])}`, shortCircuit: true };
    if (context.parentURL?.includes("/electron/main/") && /^\.\/[\w-]+$/.test(id)) return next(`${id}.ts`, context);
    return next(id, context);
  } });
  t.after(() => {
    hooks.deregister();
    Object.defineProperty(process, "platform", platform);
    delete globalThis.winGate;
    rmSync(dir, { recursive: true, force: true });
  });
  t.mock.method(globalThis, "fetch", async () => Response.json({
    success: true, data: { minimum_version: "0.0.21", update_required: true, url: "https://invalid.example" },
  }));
  Object.defineProperty(process, "platform", { value: "win32" });
  const launch = async (piDistribution) => {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ piDistribution }));
    await import(`../electron/main/entry.ts?win=${piDistribution}`);
    await setImmediate();
  };
  await launch("installed");
  assert.deepEqual(dialogs.map(box => box.buttons.length), [2, 2]);
  assert.deepEqual(installs, [[true, true]]);
  assert.equal(downloads, 1);
  assert.equal(quits, 0, "do not race the updater's deferred quit");
  await launch("zip");
  await launch("portable");
  assert.equal(quits, 2);
  assert.equal(checks, 3);
  assert.equal(boots, 0);
  assert.deepEqual(pages, []);
});
