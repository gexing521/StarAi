import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { dirname, join } from "node:path";
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));
register(pathToFileURL(join(here, "helpers/updater-module-stubs.mjs")));

const { AppUpdaterController } = await import("../electron/main/updater.ts");

class FakeUpdater extends EventEmitter {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  allowPrerelease = false;
  logger = null;
  nextVersion = "0.16.1";
  downloadStarts = [];
  cancellations = [];

  async checkForUpdates() {
    this.emit("checking-for-update");
    const info = {
      version: this.nextVersion,
      files: [],
      path: "",
      sha512: "",
      releaseDate: "2026-10-03T00:00:00.000Z",
    };
    this.emit("update-available", info);
    const cancellationToken = {
      cancel: () => {
        this.cancellations.push(info.version);
        this.emit("update-cancelled", info);
      },
    };
    const downloadPromise = this.autoDownload
      ? (this.downloadStarts.push(info.version), Promise.resolve([]))
      : null;
    return { updateInfo: info, cancellationToken, downloadPromise };
  }

  async downloadUpdate() {
    return [];
  }

  quitAndInstall() {}
}

function createController({ updater, currentVersion = "0.16.0", settings = {}, persist = async () => {} }) {
  const logger = { app: () => {} };
  const sent = [];
  const controller = new AppUpdaterController({
    logger,
    send: (channel, payload) => sent.push({ channel, payload }),
    currentVersion,
    platform: "win32",
    isPackaged: true,
    autoUpdater: updater,
    readUpdateSettings: async () => settings,
    persistDismissedVersion: persist,
  });
  return { controller, sent };
}

test("dismissing an in-app update cancels its download and disables install on quit", async () => {
  const updater = new FakeUpdater();
  const persisted = [];
  const { controller } = createController({
    updater,
    persist: async (version) => persisted.push(version),
  });

  await controller.check();
  assert.deepEqual(updater.downloadStarts, ["0.16.1"]);
  assert.equal(controller.getState().status, "downloading");

  await controller.dismiss();

  assert.deepEqual(updater.cancellations, ["0.16.1"]);
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(controller.getState().status, "available");
  assert.equal(controller.getState().dismissed, true);
  assert.deepEqual(persisted, ["0.16.1"]);
  controller.dispose();
});

test("a restored dismissal blocks that release and a newer release resumes automatic delivery", async () => {
  const updater = new FakeUpdater();
  const persisted = [];
  let clearDismissal;
  const cleared = new Promise((resolve) => {
    clearDismissal = resolve;
  });
  const { controller } = createController({
    updater,
    settings: { updatePreference: "automatic", updateDismissedVersion: "0.16.1" },
    persist: async (version) => {
      persisted.push(version);
      if (version === null) clearDismissal();
    },
  });

  await controller.check();
  assert.deepEqual(updater.downloadStarts, []);
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(controller.getState().dismissed, true);

  updater.nextVersion = "0.16.2";
  await controller.check();
  await cleared;
  assert.deepEqual(updater.downloadStarts, ["0.16.2"]);
  assert.equal(updater.autoDownload, true);
  assert.equal(updater.autoInstallOnAppQuit, true);
  assert.equal(controller.getState().dismissed, false);
  assert.deepEqual(persisted, [null]);
  controller.dispose();
});

test("an explicit check resumes a dismissed release in Automatic and stages it only once", async (t) => {
  const updater = new FakeUpdater();
  updater.nextVersion = "0.0.27";
  const persisted = [];
  const installs = [];
  updater.quitAndInstall = (...args) => installs.push(args);
  const { controller, sent } = createController({
    updater,
    currentVersion: "0.0.25",
    settings: { updatePreference: "automatic", updateDismissedVersion: "0.0.27" },
    persist: async (version) => persisted.push(version),
  });
  t.after(() => controller.dispose());

  const available = await controller.check();
  assert.equal(available.mode, "in-app");
  assert.equal(available.status, "available");
  assert.equal(available.dismissed, true);
  assert.deepEqual(updater.downloadStarts, []);
  const state = await controller.check({ manual: true });
  assert.equal(state.status, "downloading");
  assert.equal(state.dismissed, false);
  assert.equal(state.progressPercent, 0);
  assert.deepEqual(persisted, [null]);
  assert.equal(updater.autoInstallOnAppQuit, true);
  updater.emit("download-progress", { percent: 47 });
  assert.equal(sent.at(-1).payload.progressPercent, 47);
  await controller.check({ manual: true });
  updater.emit("update-downloaded", { version: "0.0.27" });
  assert.equal((await controller.check()).status, "downloaded");
  assert.deepEqual(updater.downloadStarts, ["0.0.27"]);
  assert.deepEqual(installs, []);
  controller.install();
  assert.deepEqual(installs, [[false, true]]);
});

test("Download update rechecks the feed, supports another dismissal, and keeps writes ordered", async (t) => {
  const updater = new FakeUpdater();
  const persisted = [];
  const { controller } = createController({
    updater,
    persist: async (version) => persisted.push(version),
  });
  t.after(() => controller.dispose());
  await controller.check();
  await controller.dismiss();
  await Promise.all([controller.download(), controller.download()]);
  assert.equal(controller.getState().status, "downloading");
  assert.deepEqual(updater.downloadStarts, ["0.16.1", "0.16.1"]);
  await controller.dismiss();
  assert.deepEqual(updater.cancellations, ["0.16.1", "0.16.1"]);
  assert.deepEqual(persisted, ["0.16.1", null, "0.16.1"]);
  assert.equal((await controller.check()).dismissed, true);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(updater.downloadStarts.length, 2);
});

test("an explicit check in Manual never resumes a dismissed release", async (t) => {
  const updater = new FakeUpdater();
  const persisted = [];
  const { controller } = createController({
    updater,
    settings: { updatePreference: "manual", updateDismissedVersion: updater.nextVersion },
    persist: async (version) => persisted.push(version),
  });
  t.after(() => controller.dispose());
  const state = await controller.check({ manual: true });
  assert.equal(state.status, "available");
  assert.equal(state.dismissed, true);
  await assert.rejects(controller.download(), /not supported/);
  assert.deepEqual(persisted, []);
  assert.deepEqual(updater.downloadStarts, []);
  assert.equal(updater.autoInstallOnAppQuit, false);
});

test("a later dismissal wins while an explicit retry waits for cancellation", async (t) => {
  const updater = new FakeUpdater();
  const { controller } = createController({ updater });
  t.after(() => controller.dispose());
  const cleanup = Promise.withResolvers();
  const check = updater.checkForUpdates;
  updater.checkForUpdates = async () => ({
    ...await check.call(updater), downloadPromise: cleanup.promise,
  });
  await controller.check();
  await controller.dismiss();
  updater.checkForUpdates = check;
  const retry = controller.download();
  await new Promise(setImmediate);
  assert.equal(controller.getState().status, "checking");
  await controller.dismiss();
  cleanup.resolve();
  assert.equal((await retry).dismissed, true);
  assert.deepEqual(updater.downloadStarts, [updater.nextVersion]);
  assert.equal(updater.autoInstallOnAppQuit, false);
});

test("failed explicit discovery does not authorize a later background download", async (t) => {
  const updater = new FakeUpdater();
  const persisted = [];
  const { controller } = createController({
    updater,
    settings: { updateDismissedVersion: updater.nextVersion },
    persist: async (version) => persisted.push(version),
  });
  t.after(() => controller.dispose());
  await controller.check();
  const check = updater.checkForUpdates;
  updater.checkForUpdates = async () => {
    updater.emit("checking-for-update");
    const error = new Error("offline");
    updater.emit("error", error);
    throw error;
  };
  await assert.rejects(controller.check({ manual: true }), /offline/);
  updater.checkForUpdates = check;
  assert.equal((await controller.check()).dismissed, true);
  assert.deepEqual(persisted, []);
  assert.deepEqual(updater.downloadStarts, []);
  assert.equal(updater.autoInstallOnAppQuit, false);
});
