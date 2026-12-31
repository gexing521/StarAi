import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { register } from "node:module";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));

const {
  AdhocMacUpdater,
  buildMacBundleUpdateEnv,
  deriveMacBundlePathFromExecPath,
  MAC_BUNDLE_UPDATE_SCRIPT,
  resolveMacSelfUpdateTarget,
  selectMacZipUpdateFile,
} = await import("../electron/main/mac-adhoc-updater.ts");

test("deriveMacBundlePathFromExecPath extracts .app bundles and rejects unwrapped binaries", () => {
  assert.equal(
    deriveMacBundlePathFromExecPath("/Applications/StarAI.app/Contents/MacOS/StarAI"),
    "/Applications/StarAI.app",
  );
  assert.equal(
    deriveMacBundlePathFromExecPath("/Users/demo/Applications/StarAI.app/Contents/MacOS/StarAI"),
    "/Users/demo/Applications/StarAI.app",
  );
  assert.equal(deriveMacBundlePathFromExecPath("/usr/local/bin/node"), null);
  assert.equal(deriveMacBundlePathFromExecPath(""), null);
});

test("resolveMacSelfUpdateTarget accepts writable app bundles and rejects translocation or SIP paths", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "starai-mac-target-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const appPath = join(root, "StarAI.app");
  await mkdir(join(appPath, "Contents", "MacOS"), { recursive: true });
  await writeFile(
    join(appPath, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.starailink.desktop</string>
</dict></plist>`,
  );

  const resolved = resolveMacSelfUpdateTarget({
    execPath: join(appPath, "Contents", "MacOS", "StarAI"),
  });
  assert.deepEqual(resolved, {
    bundlePath: appPath,
    parentDir: root,
    bundleId: "com.starailink.desktop",
    directlyWritable: true,
  });

  assert.equal(
    resolveMacSelfUpdateTarget({
      bundlePath: "/private/var/folders/ab/cd/T/AppTranslocation/UUID/d/StarAI.app",
      checkFilesystem: false,
    }),
    null,
  );
  assert.equal(
    resolveMacSelfUpdateTarget({
      bundlePath: "/System/Applications/StarAI.app",
      checkFilesystem: false,
    }),
    null,
  );
  assert.equal(resolveMacSelfUpdateTarget({ bundlePath: null }), null);
});

test("selectMacZipUpdateFile picks architecture-matching ZIP archives over DMGs", () => {
  const base = "https://download.starlinkaisite.com/updates/";
  const files = [
    "StarAI-0.0.30-arm64.dmg",
    "StarAI-0.0.30-arm64-mac.zip",
    "StarAI-0.0.30-x64.dmg",
    "StarAI-0.0.30-x64-mac.zip",
  ].map((name) => ({
    url: new URL(name, base),
    info: { url: name, sha512: "fixture" },
  }));

  assert.equal(selectMacZipUpdateFile(files, true)?.info.url, "StarAI-0.0.30-arm64-mac.zip");
  assert.equal(selectMacZipUpdateFile(files, false)?.info.url, "StarAI-0.0.30-x64-mac.zip");
});

test("unreadable ZIP reports one failure before a passive installer handoff", {
  skip: process.platform === "win32" || process.getuid?.() === 0,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "starai-unreadable-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const zip = join(root, "pending.zip");
  await writeFile(zip, "fixture");
  await chmod(zip, 0);
  const errors = [];
  const result = AdhocMacUpdater.prototype.doInstall.call({
    installerPath: zip, dispatchError: error => errors.push(error),
  }, { isSilent: true, isForceRunAfter: false });
  assert.equal(result, false);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "EACCES");
});

test("AdhocMacUpdater stages the architecture ZIP without changing the installed baseline", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "starai-adhoc-updater-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheBase = join(root, "cache-base");
  const appConfigDir = join(root, "resources");
  await mkdir(appConfigDir, { recursive: true });
  await writeFile(
    join(appConfigDir, "app-update.yml"),
    "provider: generic\nurl: https://download.starlinkaisite.com/updates/\nupdaterCacheDirName: starai-desktop-updater\n",
  );

  const archiveBytes = Buffer.from("fake-mac-zip-payload");
  const sha512 = createHash("sha512").update(archiveBytes).digest("base64");
  const spawned = [];
  let quitCalls = 0;

  const appAdapter = {
    version: "0.0.29",
    name: "StarAI",
    isPackaged: true,
    appUpdateConfigPath: join(appConfigDir, "app-update.yml"),
    userDataPath: join(root, "user-data"),
    baseCachePath: cacheBase,
    whenReady: async () => {},
    quit: () => {
      quitCalls += 1;
    },
    onQuit: () => {},
  };

  await mkdir(appAdapter.userDataPath, { recursive: true });
  const updater = new AdhocMacUpdater(
    {
      baseCachePath: cacheBase,
      target: {
        bundlePath: "/Applications/StarAI.app",
        parentDir: "/Applications",
        bundleId: "com.starailink.desktop",
        directlyWritable: true,
      },
      isArm64Mac: () => true,
      spawnInstaller: (env) => spawned.push(env),
    },
    appAdapter,
  );

  const info = {
    version: "0.0.30",
    files: [
      { url: "StarAI-0.0.30-arm64.dmg", sha512: "dmg-hash" },
      { url: "StarAI-0.0.30-arm64-mac.zip", sha512, size: archiveBytes.length },
      { url: "StarAI-0.0.30-x64-mac.zip", sha512: "x64-hash" },
    ],
    path: "StarAI-0.0.30-arm64-mac.zip",
    sha512,
    releaseDate: "2026-12-28T00:00:00.000Z",
  };

  updater.getUpdateInfoAndProvider = async () => ({
    info,
    provider: {
      resolveFiles: () =>
        info.files.map((f) => ({
          url: new URL(f.url, "https://download.starlinkaisite.com/updates/"),
          info: f,
        })),
    },
  });
  updater.httpExecutor = {
    download: async (url, destination) => {
      assert.equal(url.href, "https://download.starlinkaisite.com/updates/StarAI-0.0.30-arm64-mac.zip");
      await writeFile(destination, archiveBytes);
    },
  };

  let downloadedVersion = null;
  updater.on("update-downloaded", (ev) => {
    downloadedVersion = ev.version;
  });

  const cache = join(cacheBase, "starai-desktop-updater");
  await mkdir(cache, { recursive: true });
  await writeFile(join(cache, "update.zip"), "installed archive");
  await writeFile(join(cache, "current.blockmap"), "installed map");
  updater.differentialDownloadInstaller = async (_file, _options, destination) => {
    await writeFile(destination, archiveBytes);
    await writeFile(join(dirname(destination), "current.blockmap"), "pending map");
    return false;
  };
  await updater.checkForUpdates();
  const files = await updater.downloadUpdate();
  assert.equal(downloadedVersion, "0.0.30");
  assert.equal(files.length, 1);
  assert.match(files[0], /StarAI-0\.0\.30-arm64-mac\.zip$/);

  assert.equal(await readFile(join(cache, "update.zip"), "utf8"), "installed archive");
  assert.equal(await readFile(join(cache, "current.blockmap"), "utf8"), "installed map");
  assert.deepEqual(await readFile(files[0]), archiveBytes);

  const errors = [];
  updater.on("error", (error) => errors.push(error.message));
  await rm(files[0]);
  updater.quitAndInstall(false, true);
  await new Promise(setImmediate);
  assert.equal(quitCalls, 0, "missing ZIP must not close the running app");
  assert.equal(spawned.length, 0);
  assert.equal(errors.length, 1);
  await writeFile(files[0], archiveBytes);
  updater.quitAndInstall(false, true);
  updater.quitAndInstall(false, true);
  await new Promise(setImmediate);
  assert.equal(quitCalls, 1);
  const { consumeMacUpdateAttempt } = await import("../electron/main/mac-update-recovery.ts");
  assert.equal(consumeMacUpdateAttempt(appAdapter.userDataPath, appAdapter.version), true);
  assert.equal(consumeMacUpdateAttempt(appAdapter.userDataPath, appAdapter.version), false);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].STARAI_UPDATE_TARGET, "/Applications/StarAI.app");
  assert.equal(spawned[0].STARAI_UPDATE_BUNDLE_ID, "com.starailink.desktop");
  assert.equal(spawned[0].STARAI_UPDATE_RELAUNCH, "1");
  assert.equal(spawned[0].STARAI_UPDATE_ALLOW_ELEVATION, "1");
  assert.equal(spawned[0].STARAI_UPDATE_ZIP, files[0]);
  assert.equal(spawned[0].STARAI_UPDATE_CACHE_BASELINE, "1");
});

test(
  "MAC_BUNDLE_UPDATE_SCRIPT replaces a quarantined ad-hoc .app without quarantine and launches via LaunchServices",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "starai-mac-swap-e2e-"));
    t.after(() => rm(root, { recursive: true, force: true }));

    const installDir = join(root, "Applications");
    const v2BuildDir = join(root, "build-v2");
    const badBuildDir = join(root, "build-bad");
    const stageRoot = join(root, "cache");
    await mkdir(join(installDir, "StarAI.app", "Contents", "MacOS"), { recursive: true });
    await mkdir(join(v2BuildDir, "StarAI.app", "Contents", "MacOS"), { recursive: true });
    await mkdir(join(badBuildDir, "StarAI.app", "Contents", "MacOS"), { recursive: true });

    const plistFor = (bundleId, version) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>StarAI</string>
  <key>CFBundleIdentifier</key><string>${bundleId}</string>
  <key>CFBundleName</key><string>StarAI</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>`;

    await writeFile(
      join(installDir, "StarAI.app", "Contents", "Info.plist"),
      plistFor("com.starailink.desktop", "0.0.29"),
    );
    await writeFile(
      join(v2BuildDir, "StarAI.app", "Contents", "Info.plist"),
      plistFor("com.starailink.desktop", "0.0.30"),
    );
    await writeFile(
      join(badBuildDir, "StarAI.app", "Contents", "Info.plist"),
      plistFor("com.other.unrelated", "0.0.30"),
    );

    const cSource = join(root, "main.c");
    const markerFile = join(root, "launched.txt");
    await writeFile(
      cSource,
      `#include <stdio.h>
int main(void) {
  FILE *f = fopen(${JSON.stringify(markerFile)}, "w");
  if (f) { fprintf(f, "%s", APP_VER); fclose(f); }
  return 0;
}\n`,
    );

    execFileSync("clang", ["-DAPP_VER=\"0.0.29\"", cSource, "-o", join(installDir, "StarAI.app", "Contents", "MacOS", "StarAI")]);
    execFileSync("clang", ["-DAPP_VER=\"0.0.30\"", cSource, "-o", join(v2BuildDir, "StarAI.app", "Contents", "MacOS", "StarAI")]);
    execFileSync("clang", ["-DAPP_VER=\"0.0.30\"", cSource, "-o", join(badBuildDir, "StarAI.app", "Contents", "MacOS", "StarAI")]);

    const installedApp = join(installDir, "StarAI.app");
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", installedApp]);
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", join(v2BuildDir, "StarAI.app")]);
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", join(badBuildDir, "StarAI.app")]);

    // The detached process may lose a file even after handoff. Wait for our
    // temporary fixture to exit so this test needs no sleeps or real profile.
    const missing = buildMacBundleUpdateEnv({
      pid: 0, zipPath: join(root, "lost.zip"), targetBundlePath: installedApp,
      bundleId: "com.starailink.desktop", stageRoot, relaunch: true, allowElevation: false,
      logPath: join(root, "missing.log"),
    });
    const waitForOpen = MAC_BUNDLE_UPDATE_SCRIPT.replaceAll("/usr/bin/open -n", "/usr/bin/open -W -n");
    assert.throws(() => execFileSync("/bin/sh", ["-c", waitForOpen], { env: missing }));
    assert.equal(await readFile(markerFile, "utf8"), "0.0.29");
    await rm(markerFile);
    assert.throws(() => execFileSync("/bin/sh", ["-c", waitForOpen], {
      env: { ...missing, STARAI_UPDATE_RELAUNCH: "0" },
    }));
    await assert.rejects(readFile(markerFile), { code: "ENOENT" });

    // If LaunchServices rejects the replacement, restore and reopen the old
    // app before testing browser metadata on the passive-install path.
    const goodZip = join(root, "StarAI-0.0.30-arm64-mac.zip");
    execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", join(v2BuildDir, "StarAI.app"), goodZip]);
    await writeFile(join(stageRoot, "update.zip"), "installed");
    await writeFile(join(stageRoot, "current.blockmap"), "old map");
    const archive = await readFile(goodZip);
    const rejectNewLaunch = waitForOpen.replace('&& ! /usr/bin/open -W -n "$STARAI_UPDATE_TARGET";', '&& ! false;');
    assert.notEqual(rejectNewLaunch, waitForOpen);
    assert.throws(() => execFileSync("/bin/sh", ["-c", rejectNewLaunch], {
      env: { ...missing, STARAI_UPDATE_ZIP: goodZip },
    }));
    assert.match(await readFile(join(installedApp, "Contents", "Info.plist"), "utf8"), /0\.0\.29/);
    assert.equal(await readFile(markerFile, "utf8"), "0.0.29");
    await rm(markerFile);
    assert.equal(await readFile(join(stageRoot, "update.zip"), "utf8"), "installed");
    assert.equal(await readFile(join(stageRoot, "current.blockmap"), "utf8"), "old map");

    // Exercise the elevated helper on user-owned fixtures without requesting
    // authorization. Only replace its LaunchServices handoff with a rejection.
    const helper = MAC_BUNDLE_UPDATE_SCRIPT.match(/<<'EOS'\n([\s\S]+?)\nEOS\n/)?.[1];
    assert.ok(helper);
    const rejected = helper.replace(/! \/bin\/launchctl asuser [^\n]+?; then/, "! false; then");
    assert.notEqual(rejected, helper);
    const uid = String(process.getuid());
    const backup = join(installDir, "backup.app");
    assert.throws(() => execFileSync("/bin/sh", [
      "-c", rejected, "test-helper", join(v2BuildDir, "StarAI.app"), installedApp,
      join(installDir, "stage.app"), backup, `${uid}:${process.getgid()}`, uid, "1",
    ]), error => error.status === 1);
    assert.match(await readFile(join(installedApp, "Contents", "Info.plist"), "utf8"), /0\.0\.29/);
    await assert.rejects(readFile(join(backup, "Contents", "Info.plist")), { code: "ENOENT" });

    // Simulate initial browser-downloaded install with quarantine xattr.
    execFileSync("xattr", [
      "-w",
      "com.apple.quarantine",
      "01c1;6b31c46a;Safari;00000000-0000-0000-0000-000000000000",
      installedApp,
    ]);

    // 1. Mismatched bundle ID ZIP must be rejected without touching the installed v0.0.29 app.
    const badZip = join(root, "bad-update.zip");
    execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", join(badBuildDir, "StarAI.app"), badZip]);
    assert.throws(() => {
      execFileSync("/bin/sh", ["-c", MAC_BUNDLE_UPDATE_SCRIPT], {
        env: buildMacBundleUpdateEnv({
          pid: 0,
          zipPath: badZip,
          targetBundlePath: installedApp,
          bundleId: "com.starailink.desktop",
          stageRoot,
          relaunch: false,
          allowElevation: false,
          logPath: join(root, "bad.log"),
        }),
      });
    });
    assert.match(await readFile(join(installedApp, "Contents", "Info.plist"), "utf8"), /0\.0\.29/);

    // 2. Valid v0.0.30 ZIP (even if carrying browser quarantine!) swaps cleanly, strips quarantine, and launches via `open`.
    execFileSync("xattr", [
      "-w",
      "com.apple.quarantine",
      "0081;6b31c46a;Safari;11111111-1111-1111-1111-111111111111",
      goodZip,
    ]);

    execFileSync("/bin/sh", ["-c", MAC_BUNDLE_UPDATE_SCRIPT], {
      env: buildMacBundleUpdateEnv({
        pid: 0,
        zipPath: goodZip,
        targetBundlePath: installedApp,
        bundleId: "com.starailink.desktop",
        stageRoot,
        relaunch: false,
        allowElevation: false,
        logPath: join(root, "good.log"),
      }),
    });

    assert.match(await readFile(join(installedApp, "Contents", "Info.plist"), "utf8"), /0\.0\.30/);
    assert.deepEqual(await readFile(join(stageRoot, "update.zip")), archive);
    await assert.rejects(readFile(join(stageRoot, "current.blockmap")), { code: "ENOENT" });
    const xattrs = execFileSync("xattr", [installedApp], { encoding: "utf8" });
    assert.doesNotMatch(xattrs, /com\.apple\.quarantine/);
    execFileSync("codesign", ["--verify", "--deep", "--strict", installedApp]);

    // Launch through macOS LaunchServices (`open -W`) to confirm Gatekeeper does not block.
    execFileSync("/usr/bin/open", ["-W", installedApp]);
    assert.equal(await readFile(markerFile, "utf8"), "0.0.30");
  },
);
