import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Real policy, dialog, boot engine, architecture selection and handoff. Only the
// OS, updater transport and anonymous policy endpoint are replaced.
test("macOS startup offers manual recovery, never admits an old binary and cleans up progress on retry", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "mac-boot-"));
  const resources = join(root, "StarAI.app", "Contents", "Resources");
  mkdirSync(resources, { recursive: true });
  writeFileSync(join(resources, "package.json"), "{}");
  writeFileSync(join(resources, "app-update.yml"), "provider: generic\n");
  const original = Object.getOwnPropertyDescriptors(process);
  for (const [name, value] of Object.entries({
    platform: "darwin", resourcesPath: resources, execPath: join(resources, "..", "MacOS", "StarAI"),
  })) {
    Object.defineProperty(process, name, { value, configurable: true });
    t.after(() => { if (original[name]) Object.defineProperty(process, name, original[name]); else delete process[name]; });
  }
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const windows = [], dialogs = [], pages = [], installs = [];
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true, getVersion: () => "0.0.31", getAppPath: () => resources, getPath: () => root,
    getLocale: () => "zh-CN", getName: () => "StarAI", whenReady: async () => {},
  });
  class BrowserWindow extends EventEmitter {
    destroyed = false;
    progress = [];
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler() {}, executeJavaScript: async (source) => { this.lastPaint = source; },
    });
    constructor(options) { super(); this.options = options; windows.push(this); }
    async loadURL(url) { this.page = decodeURIComponent(url); }
    setProgressBar(value) { this.progress.push(value); }
    isDestroyed() { return this.destroyed; }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.emit("closed");
      // Electron may deliver this after the native window's closed callback.
      setImmediate(() => { if (!app.emit("window-all-closed")) earlyQuits++; });
    }
  }
  let earlyQuits = 0;
  let engine, checks = 0, cancels = 0, versionFloor = "0.0.32";
  const attempts = [];
  class BaseUpdater extends EventEmitter {
    constructor() { super(); engine = this; this.app = app; }
    async checkForUpdates() {
      checks++;
      this.attempt = attempts.shift();
      this.emit("update-available", { version: "0.0.33" });
      return { isUpdateAvailable: true, updateInfo: { version: "0.0.33" }, cancellationToken: { cancel() { cancels++; } } };
    }
    async downloadUpdate() {
      this.emit("download-progress", { percent: 45.3 });
      if (this.attempt === "close") {
        windows.at(-1).destroy();
        return new Promise(() => {});
      }
      if (this.attempt === "missing") {
        const dmg = { url: new URL("https://example.invalid/update.dmg"), info: { url: "update.dmg" } };
        return this.doDownloadUpdate({ updateInfoAndProvider: { provider: { resolveFiles: () => [dmg] } } });
      }
      this.emit("update-downloaded", { version: "0.0.33" });
      return ["fixture.zip"];
    }
    install(...args) { installs.push(args); return false; }
  }
  const autoUpdater = Object.assign(new EventEmitter(), {
    checkForUpdates() { queueMicrotask(() => this.emit("update-downloaded")); },
  });
  t.after(() => app.emit("will-quit"));
  class MacUpdater extends BaseUpdater {
    quitAndInstall() { installs.push(["squirrel"]); }
  }
  const answers = [];
  globalThis.macBoot = {
    app, BrowserWindow, powerMonitor: new EventEmitter(), BaseUpdater, MacUpdater, autoUpdater,
    shell: { async openExternal(url) { pages.push(url); } },
    dialog: { async showMessageBox(box) {
      dialogs.push(box);
      assert.ok(windows.every(w => w.destroyed));
      const answer = answers.shift();
      return { response: answer === undefined ? box.cancelId : answer };
    } },
  };
  const stubs = {
    electron: "export const {app, BrowserWindow, powerMonitor, shell, dialog, autoUpdater} = globalThis.macBoot;",
    "electron-updater": "export default {BaseUpdater: globalThis.macBoot.BaseUpdater, MacUpdater: globalThis.macBoot.MacUpdater, NsisUpdater: class {}};",
  };
  const hooks = registerHooks({ resolve(id, context, next) {
    if (Object.hasOwn(stubs, id)) return { url: `data:text/javascript,${encodeURIComponent(stubs[id])}`, shortCircuit: true };
    if (context.parentURL?.includes("/electron/main/") && /^\.\/[\w-]+$/.test(id)) return next(`${id}.ts`, context);
    return next(id, context);
  } });
  t.after(() => { hooks.deregister(); delete globalThis.macBoot; });
  t.mock.method(globalThis, "fetch", async () => Response.json({ success: true, data: {
    minimum_version: versionFloor, update_required: Boolean(versionFloor), url: "https://example.invalid",
  } }));
  t.mock.method(console, "warn", () => {});
  const { checkInstalledStarAiVersion } = await import("../electron/main/star-ai-upgrade-dialog.ts");
  attempts.push("missing");
  answers.push(1, 2); // download page, then quit instead of automatically attempting again
  assert.equal(await checkInstalledStarAiVersion(), false);
  assert.deepEqual(dialogs[0].buttons, ["重试", "打开下载页", "退出 StarAI"]);
  assert.deepEqual(pages, ["https://starlinkaisite.com/download"]);
  assert.equal(checks, 1);
  assert.equal(engine.channel, "manual");
  assert.equal(windows.length, 1);
  assert.equal(windows[0].options.webPreferences.sandbox, true);
  assert.match(windows[0].page, /0\.0\.31.*0\.0\.32/);
  assert.ok(windows[0].progress.includes(0.45));
  assert.equal(engine.listenerCount("download-progress"), 0);
  assert.equal(engine.listenerCount("update-available"), 0);
  assert.deepEqual(installs, []);

  attempts.push("close", "success");
  answers.push(0); // cancel the first transfer and explicitly retry
  const before = cancels;
  engine.install = (...args) => { installs.push(args); return true; };
  app.quit = () => {};
  assert.equal(await checkInstalledStarAiVersion(), "installing");
  assert.equal(cancels, before + 1);
  assert.deepEqual(installs, [[true, true]]);
  assert.equal(windows.length, 3);
  assert.ok(windows.every(w => w.destroyed));
  assert.equal(earlyQuits, 0, "closing the last progress window must not quit before recovery or installation");
  assert.equal(app.listenerCount("window-all-closed"), 0);
  assert.equal(engine.listenerCount("download-progress"), 0);

  writeFileSync(join(root, "starai-mac-update-attempt"), "0.0.31");
  answers.push(2);
  assert.equal(await checkInstalledStarAiVersion(), false);
  assert.equal(checks, 3, "recovery must wait for a deliberate retry");
  assert.match(dialogs.at(-1).detail, /更新/);
  versionFloor = "";
  writeFileSync(join(root, "starai-mac-update-attempt"), "0.0.31");
  assert.equal(await checkInstalledStarAiVersion(), true);
  assert.match(dialogs.at(-1).message, /更新/);
  assert.equal(dialogs.at(-1).buttons.length, 2);
  writeFileSync(join(resources, "package.json"), JSON.stringify({ piMacUpdateSigning: "developer-id" }));
  const signed = await import("../electron/main/windows-update-boot.ts?signed");
  attempts.push("success", "success");
  const check = autoUpdater.checkForUpdates;
  autoUpdater.checkForUpdates = () => queueMicrotask(() => autoUpdater.emit("error", new Error("Native verification failed")));
  await assert.rejects(signed.stageBeforeBoot("0.0.32"), /Native verification failed/);
  assert.deepEqual(installs, [[true, true]], "ZIP staging alone must not quit the app");
  assert.equal(autoUpdater.listenerCount("update-downloaded"), 0);
  autoUpdater.checkForUpdates = check;
  assert.equal(await signed.stageBeforeBoot("0.0.32"), "installing");
  assert.equal(autoUpdater.listenerCount("error"), 0);
  assert.ok(engine instanceof MacUpdater);
  assert.equal(engine.channel, undefined);
  assert.deepEqual(installs.at(-1), ["squirrel"]);
  app.emit("will-quit");
});
