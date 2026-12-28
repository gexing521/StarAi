import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { GenericProvider } from "electron-updater/out/providers/GenericProvider.js";
import { NsisUpdater } from "electron-updater/out/NsisUpdater.js";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHooks } from "node:module";
import test from "node:test";
import {
  buildBugReportUrl,
  GITHUB_REPO,
} from "@pi-desktop/shared";

const electronStub = "data:text/javascript," + encodeURIComponent(`
  export const app = { isPackaged: true, getAppPath: () => process.cwd() };
  export const net = { fetch: globalThis.fetch };
  export const opened = [];
  export const shell = { openExternal: async (url) => opened.push(url) };
`);
const updaterStub = "data:text/javascript," + encodeURIComponent(`
  export default { BaseUpdater: class {}, NsisUpdater: class {}, autoUpdater: {} };
`);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "electron") return { url: electronStub, shortCircuit: true };
    if (specifier === "electron-updater") return { url: updaterStub, shortCircuit: true };
    if (context.parentURL?.includes("/electron/main/") && /^\.\/[\w-]+$/.test(specifier)) {
      return next(specifier + ".ts", context);
    }
    return next(specifier, context);
  },
});

const {
  AppUpdaterController,
  compareReleaseVersions,
  RELEASES_URL,
} = await import("../electron/main/updater.ts");
const { opened } = await import(electronStub);
hooks.deregister();

const noopLogger = { app: () => {} };

test("an immediate in-app retry waits for NSIS to release its cancelled download", async (t) => {
  const engine = new NsisUpdater(null, { isPackaged: true, version: "0.0.25" });
  const info = { version: "0.0.27", files: [{ url: "StarAI-Setup.exe" }] };
  const cleanup = Promise.withResolvers();
  const transfers = [];
  let checks = 0;
  // Keep electron-updater's real check, event ordering and transfer coalescing.
  // Replace only remote discovery and the file transfer; never run an installer.
  engine.getUpdateInfoAndProvider = async () => {
    checks++;
    return { info, provider: {} };
  };
  engine.doDownloadUpdate = async ({ cancellationToken }) => {
    transfers.push(cancellationToken);
    if (transfers.length === 1) {
      await cleanup.promise;
      engine.emit("update-cancelled", info);
      return [];
    }
    engine.emit("update-downloaded", info);
    return ["StarAI-Setup.exe"];
  };
  const controller = new AppUpdaterController({
    ...await profile(t, "provider: generic\n", { piDistribution: "installed" }),
    logger: noopLogger, send() {}, currentVersion: "0.0.25", platform: "win32",
    isPackaged: true, autoUpdater: engine,
  });
  t.after(() => controller.dispose());
  await controller.check();
  await controller.dismiss();
  assert.equal(transfers[0].cancelled, true);
  const retry = controller.download();
  await new Promise(setImmediate);
  assert.equal(controller.getState().status, "checking");
  assert.equal(checks, 1);
  assert.equal(engine.autoInstallOnAppQuit, false);
  cleanup.resolve();
  assert.equal((await retry).status, "downloaded");
  assert.equal(checks, 2);
  assert.equal(transfers.length, 2);
  assert.equal(transfers[1].cancelled, false);
  assert.equal(engine.autoInstallOnAppQuit, true);
});

test("mandatory Windows delivery stages only eligible installed builds until normal exit", async (t) => {
  for (const [distribution, version, expected] of [
    ["installed", "0.0.22", "staged"],
    ["installed", "0.0.21", "staged"],
    ["installed", "0.0.20", "failed"],
    ["installed", "0.0.22-beta.1", "failed"],
    ["zip", "0.0.22", "unsupported"],
    ["portable", "0.0.22", "unsupported"],
  ]) {
    const engine = makeAutoUpdater();
    let downloads = 0;
    const installs = [];
    engine.checkForUpdates = async () => {
      engine.emit("update-available", { version });
      assert.equal(engine.autoDownload, false, "the policy must validate the feed before download");
      return { isUpdateAvailable: true, updateInfo: { version }, downloadPromise: null };
    };
    engine.downloadUpdate = async () => {
      downloads++;
      engine.emit("update-downloaded", { version });
      assert.equal(engine.autoInstallOnAppQuit, true, "must be armed before NSIS registers its quit handler");
      return ["StarAI-Setup.exe"];
    };
    engine.quitAndInstall = (...args) => installs.push(args);
    const controller = new AppUpdaterController({
      ...await profile(t, "provider: generic\n", { piDistribution: distribution }),
      logger: noopLogger, send() {}, currentVersion: "0.0.19", platform: "win32", isPackaged: true,
      autoUpdater: engine, readUpdateSettings: async () => ({ updatePreference: "manual", updateDismissedVersion: version }),
    });
    const count = opened.length;
    assert.equal(await controller.stageRequiredUpdate("0.0.21"), expected);
    assert.equal(opened.length, count);
    assert.deepEqual(installs, []);
    assert.equal(downloads, expected === "staged" ? 1 : 0);
    if (expected === "staged") {
      assert.equal(engine.autoInstallOnAppQuit, true);
      assert.equal(await controller.stageRequiredUpdate("0.0.21"), "staged");
      assert.equal(controller.getState().mode, "in-app");
      assert.equal(downloads, 1);
      controller.clearRequiredUpdate();
      assert.equal(engine.autoInstallOnAppQuit, false);
      assert.equal(controller.getState().mode, "manual");
      assert.notEqual(controller.getState().status, "downloaded");
    }
    controller.dispose();
  }
});

test("rollback disarms a late mandatory download and restores ordinary checks", async (t) => {
  const engine = makeAutoUpdater();
  const info = { version: "0.0.22" };
  const started = Promise.withResolvers(), done = Promise.withResolvers();
  engine.checkForUpdates = async () => {
    engine.emit("update-available", info);
    return { isUpdateAvailable: true, updateInfo: info };
  };
  engine.downloadUpdate = async () => {
    started.resolve();
    await done.promise;
    engine.emit("update-downloaded", info);
    return ["StarAI-Setup.exe"];
  };
  const controller = new AppUpdaterController({
    ...await profile(t, "provider: generic\n", { piDistribution: "installed" }),
    logger: noopLogger, send() {}, currentVersion: "0.0.19", platform: "win32", autoUpdater: engine,
  });
  const pending = controller.stageRequiredUpdate("0.0.21");
  await started.promise;
  controller.clearRequiredUpdate();
  done.resolve();
  assert.equal(await pending, "failed");
  assert.equal(engine.autoInstallOnAppQuit, false);
  assert.throws(() => controller.install(), /no downloaded update/);
  await controller.check();
  assert.equal(engine.autoDownload, true);
  controller.dispose();
});

test("a higher floor disarms ordinary downloads; Settings retries without a browser", async (t) => {
  const engine = makeAutoUpdater();
  const controller = new AppUpdaterController({
    ...await profile(t, "provider: generic\n", { piDistribution: "installed" }),
    logger: noopLogger, send() {}, currentVersion: "0.0.19", platform: "win32", autoUpdater: engine,
  });
  let version = "0.0.20";
  const installs = [];
  engine.quitAndInstall = (...args) => installs.push(args);
  engine.checkForUpdates = async () => {
    engine.emit("update-available", { version });
    return { isUpdateAvailable: true, updateInfo: { version } };
  };
  engine.downloadUpdate = async () => {
    engine.emit("update-downloaded", { version });
    return ["StarAI-Setup.exe"];
  };
  await controller.check();
  engine.emit("update-downloaded", { version });
  assert.equal(engine.autoInstallOnAppQuit, true);
  const required = controller.stageRequiredUpdate("0.0.21");
  assert.equal(engine.autoInstallOnAppQuit, false);
  assert.equal(await required, "failed");
  assert.throws(() => controller.install(), /no downloaded update/);
  const count = opened.length;
  await controller.openReleases();
  assert.equal(opened.length, count);
  version = "0.0.21";
  assert.equal((await controller.check({ manual: true })).status, "downloaded");
  assert.deepEqual(installs, []);
  controller.install();
  assert.deepEqual(installs, [[true, true]]);
  controller.dispose();
});

test("StarAI repo metadata and feedback links point to gexing521/StarAi", () => {
  assert.equal(GITHUB_REPO, "gexing521/StarAi");
  assert.equal(RELEASES_URL, "https://starlinkaisite.com/download");
  const url = new URL(
    buildBugReportUrl({
      version: "0.24.0-beta.5",
      platform: "darwin",
      arch: "arm64",
      protocolVersion: 11,
      hostVersion: "0.24.0-beta.5",
    }),
  );
  assert.equal(url.pathname, "/gexing521/StarAi/issues/new");
  assert.match(url.searchParams.get("environment") ?? "", /^StarAI 0\.24\.0-beta\.5/);
});

test("compareReleaseVersions orders stable releases above beta prereleases", () => {
  assert.ok(compareReleaseVersions("0.24.0", "0.24.0-beta.5") > 0);
  assert.ok(compareReleaseVersions("0.24.0-beta.6", "0.24.0-beta.5") > 0);
  assert.ok(compareReleaseVersions("1.0.0", "0.24.0-beta.5") > 0);
  assert.equal(compareReleaseVersions("v0.24.0-beta.5", "0.24.0-beta.5"), 0);
  assert.ok(compareReleaseVersions("0.23.0", "0.24.0-beta.5") < 0);
});

function makeAutoUpdater() {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    allowPrerelease: false,
    logger: null,
    checkForUpdates: async () => {
      emitter.emit("checking-for-update");
      const err = new Error("No published versions on GitHub (404)");
      emitter.emit("error", err);
      throw err;
    },
    downloadUpdate: async () => [],
    quitAndInstall: () => {},
  });
}

async function profile(t, config, metadata = {}) {
  const path = await mkdtemp(join(tmpdir(), "starai-feed-test-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  await writeFile(join(path, "app-update.yml"), config);
  await writeFile(join(path, "package.json"), JSON.stringify(metadata));
  return { appPath: path, resourcesPath: path };
}

test("legacy GitHub feeds retain the Releases API fallback for missing manifests", async (t) => {
  const paths = await profile(t, "provider: github\n");
  // Case 1: repo has 0 releases (404) -> cleanly reports up-to-date
  const upToDateController = new AppUpdaterController({
    ...paths,
    logger: noopLogger,
    send: () => {},
    currentVersion: "0.24.0-beta.5",
    isPackaged: true,
    platform: "darwin",
    autoUpdater: makeAutoUpdater(),
    fetchImpl: async () => new Response("Not Found", { status: 404 }),
  });
  const state1 = await upToDateController.check({ manual: true });
  assert.equal(state1.status, "up-to-date");
  assert.equal(state1.error, undefined);

  // Case 2: repo has newer stable release v0.25.0 -> reports available + release URL
  const availableController = new AppUpdaterController({
    ...paths,
    logger: noopLogger,
    send: () => {},
    currentVersion: "0.24.0-beta.5",
    isPackaged: true,
    platform: "darwin",
    autoUpdater: makeAutoUpdater(),
    fetchImpl: async () =>
      Response.json({
        tag_name: "v0.25.0",
        body: "StarAI 0.25.0 release notes",
        html_url: "https://github.com/gexing521/StarAi/releases/tag/v0.25.0",
        draft: false,
      }),
  });
  const state2 = await availableController.check({ manual: true });
  assert.equal(state2.status, "available");
  assert.equal(state2.availableVersion, "0.25.0");
  assert.equal(
    state2.releasesUrl,
    RELEASES_URL,
  );
  assert.equal(state2.mode, "manual");
});


test("a missing CDN manifest reports a feed error and keeps manual recovery on the website", async (t) => {
  const config = await readFile(new URL("../resources/app-update.yml", import.meta.url), "utf8");
  const controller = new AppUpdaterController({
    ...await profile(t, config), logger: noopLogger, send() {},
    currentVersion: "0.0.1", platform: "win32", isPackaged: true,
    autoUpdater: makeAutoUpdater(), fetchImpl: () => assert.fail("unexpected GitHub fallback"),
  });
  await assert.rejects(controller.check({ manual: true }), /404/);
  assert.equal(controller.getState().status, "error");
  await controller.openReleases();
  assert.equal(opened.at(-1), "https://starlinkaisite.com/download");
  controller.dispose();
});

test("macOS supports in-app updates for both Developer ID and installed ad-hoc bundles while keeping translocated mounts manual", async (t) => {
  const bundleRoot = await mkdtemp(join(tmpdir(), "starai-mac-app-"));
  t.after(() => rm(bundleRoot, { recursive: true, force: true }));
  const writableApp = join(bundleRoot, "StarAI.app");
  await mkdir(join(writableApp, "Contents", "MacOS"), { recursive: true });
  await writeFile(
    join(writableApp, "Contents", "Info.plist"),
    "<plist><dict><key>CFBundleIdentifier</key><string>com.starailink.desktop</string></dict></plist>",
  );
  const translocatedApp = "/private/var/folders/xx/yy/T/AppTranslocation/1234/d/StarAI.app";

  for (const { label, signed, macBundlePath, expectInApp, expectedFeed } of [
    {
      label: "developer-id",
      signed: true,
      macBundlePath: writableApp,
      expectInApp: true,
      expectedFeed: "latest-mac.yml",
    },
    {
      label: "adhoc-installed",
      signed: false,
      macBundlePath: writableApp,
      expectInApp: true,
      expectedFeed: "manual-mac.yml",
    },
    {
      label: "adhoc-translocated",
      signed: false,
      macBundlePath: translocatedApp,
      expectInApp: false,
      expectedFeed: "manual-mac.yml",
    },
  ]) {
    const paths = await profile(t, "provider: generic\n", signed ? { piMacUpdateSigning: "developer-id" } : {});
    const updater = makeAutoUpdater();
    const base = "https://download.starlinkaisite.com/updates/";
    const provider = new GenericProvider({ provider: "generic", url: base }, updater, { platform: "darwin" });
    const file = "StarAI-0.0.2-arm64-mac.zip";
    let manifest;
    provider.httpRequest = async (url) => {
      manifest = url.href;
      return "version: 0.0.2\nfiles:\n  - url: " + file + "\n    sha512: fixture";
    };
    updater.checkForUpdates = async () => {
      const info = await provider.getLatestVersion();
      assert.equal(provider.resolveFiles(info)[0].url.href, base + file, label);
      updater.emit("update-available", info);
      return null;
    };
    const controller = new AppUpdaterController({
      ...paths,
      macBundlePath,
      logger: noopLogger,
      send() {},
      currentVersion: "0.0.1",
      platform: "darwin",
      isPackaged: true,
      autoUpdater: updater,
      readUpdateSettings: async () => ({ updatePreference: "automatic" }),
    });
    await controller.check();
    controller.setPreference("automatic");
    assert.equal(manifest, base + expectedFeed, label);
    assert.equal(updater.channel, signed ? undefined : "manual", label);
    if (!signed) assert.equal(updater.allowDowngrade, false, label);
    assert.equal(controller.getState().automaticSupported, expectInApp, label);
    assert.equal(controller.getState().mode, expectInApp ? "in-app" : "manual", label);
    assert.equal(controller.getState().availableVersion, "0.0.2", label);
    assert.equal(updater.autoDownload, expectInApp, label);
    assert.equal(updater.autoInstallOnAppQuit, expectInApp, label);
    if (!expectInApp) {
      assert.equal(controller.getState().manualReminder, true, label);
      await assert.rejects(controller.download(), /not supported/);
      assert.throws(() => controller.install(), /no downloaded update/);
    }
    controller.dispose();
  }
});

test("mandatory macOS delivery stages in-app updates for installed ad-hoc bundles", async (t) => {
  const bundleRoot = await mkdtemp(join(tmpdir(), "starai-mac-req-"));
  t.after(() => rm(bundleRoot, { recursive: true, force: true }));
  const writableApp = join(bundleRoot, "StarAI.app");
  await mkdir(join(writableApp, "Contents", "MacOS"), { recursive: true });

  const engine = makeAutoUpdater();
  let downloads = 0;
  engine.checkForUpdates = async () => {
    engine.emit("update-available", { version: "0.0.30" });
    return { isUpdateAvailable: true, updateInfo: { version: "0.0.30" }, downloadPromise: null };
  };
  engine.downloadUpdate = async () => {
    downloads++;
    engine.emit("update-downloaded", { version: "0.0.30" });
    return ["StarAI-0.0.30-arm64-mac.zip"];
  };
  const controller = new AppUpdaterController({
    ...await profile(t, "provider: generic\n"),
    macBundlePath: writableApp,
    logger: noopLogger,
    send() {},
    currentVersion: "0.0.29",
    platform: "darwin",
    isPackaged: true,
    autoUpdater: engine,
  });
  t.after(() => controller.dispose());
  assert.equal(await controller.stageRequiredUpdate("0.0.30"), "staged");
  assert.equal(downloads, 1);
  assert.equal(engine.autoInstallOnAppQuit, true);
  controller.deferMacInstallForRelaunch();
  engine.emit("update-downloaded", { version: "0.0.30" });
  assert.equal(engine.autoInstallOnAppQuit, false, "a late event cannot rearm a competing installer");
});

test("an admin-owned macOS install requires an explicit restart, including a staged mandatory update", async (t) => {
  const engine = makeAutoUpdater();
  const controller = new AppUpdaterController({
    ...await profile(t, "provider: generic\n"), logger: noopLogger, send() {},
    currentVersion: "0.0.31", platform: "darwin", isPackaged: true, autoUpdater: engine,
    resolveMacTarget: () => ({ bundlePath: "/Applications/StarAI.app", parentDir: "/Applications",
      bundleId: "com.starailink.desktop", directlyWritable: false }),
  });
  t.after(() => controller.dispose());
  engine.checkForUpdates = async () => {
    engine.emit("update-available", { version: "0.0.32" });
    return null;
  };
  await controller.check();
  assert.equal(engine.autoDownload, true);
  assert.equal(engine.autoInstallOnAppQuit, false);
  engine.emit("update-downloaded", { version: "0.0.32" });
  assert.equal(controller.getState().requiresAdminRestart, true);
  assert.equal(controller.getState().status, "downloaded");
  assert.equal(engine.autoInstallOnAppQuit, false);
  assert.equal(await controller.stageRequiredUpdate("0.0.32"), "staged");
  assert.equal(engine.autoInstallOnAppQuit, false);
  const installs = [];
  engine.quitAndInstall = (...args) => installs.push(args);
  controller.install();
  controller.install();
  assert.deepEqual(installs, [[true, true]]);
});

test("failed macOS handoff releases the quit latch and reports an error to the restart action", async (t) => {
  const paths = await profile(t, "provider: generic\n");
  const engine = makeAutoUpdater();
  const macBundlePath = join(paths.appPath, "StarAI.app");
  await mkdir(macBundlePath);
  const controller = new AppUpdaterController({
    ...paths, macBundlePath, logger: noopLogger, send() {}, currentVersion: "0.0.31",
    platform: "darwin", isPackaged: true, autoUpdater: engine,
  });
  t.after(() => controller.dispose());
  engine.emit("update-downloaded", { version: "0.0.32" });
  engine.quitAndInstall = () => engine.emit("error", new Error("missing ZIP"));
  assert.throws(() => controller.install(), /missing ZIP/);
  assert.equal(controller.isInstallingUpdate(), false);
  assert.equal(engine.autoInstallOnAppQuit, false);
  assert.equal(controller.getState().status, "error");
});
