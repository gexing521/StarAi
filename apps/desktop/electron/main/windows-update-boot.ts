import { packagedUpdateProvider, readPackagedMetadata } from "./update-metadata.ts";
import { app } from "electron";
import electronUpdater from "electron-updater";
import type { AppUpdater } from "electron-updater";
import { downloadMacUpdateAtBoot } from "./mac-update-progress.ts";
import { AdhocMacUpdater, resolveMacSelfUpdateTarget } from "./mac-adhoc-updater.ts";
import { relocateUpdateCacheBasePath, resolveUpdateCacheOverride, UPDATE_CACHE_DIR_ENV } from "./update-cache";
import { downloadRequired, meetsFloor, type RequiredResult } from "./windows-required-update.ts";
import { raceWithTimeout } from "./update-timeout.ts";

// No business services or user settings are available before startup admission.
// Keep this instance isolated from the normal updater if the policy rolls back.
class BootWindowsUpdater extends electronUpdater.NsisUpdater {
  downloadedVersion?: string;
  constructor() {
    super();
    const directory = resolveUpdateCacheOverride(process.env[UPDATE_CACHE_DIR_ENV]);
    if (directory) relocateUpdateCacheBasePath(this.app, directory);
    this.on("update-downloaded", (info) => { this.downloadedVersion = info.version; });
    this.on("error", (error) => console.warn("Required update failed:", error.message));
  }
}

function createBootMacUpdater(developerId: boolean): BootEngine {
  const updater: BootEngine = developerId ? new electronUpdater.MacUpdater() : new AdhocMacUpdater({
    baseCachePath: resolveUpdateCacheOverride(process.env[UPDATE_CACHE_DIR_ENV]),
    target: resolveMacSelfUpdateTarget(),
  });
  if (!developerId && packagedUpdateProvider(process.resourcesPath) === "generic") {
    updater.channel = "manual";
    updater.allowDowngrade = false;
  }
  updater.on("update-downloaded", info => { updater.downloadedVersion = info.version; });
  updater.on("error", error => console.warn("Required macOS update failed:", error.message));
  return updater;
}

// With autoInstallOnAppQuit off, MacUpdater's download event only means
// the local ZIP proxy is ready. Wait for native validation before quitting.
async function stageNativeMacUpdate(): Promise<void> {
  const { autoUpdater } = await import("electron");
  const ready = Promise.withResolvers<void>();
  const downloaded = () => ready.resolve();
  const failed = (error: Error) => ready.reject(error);
  autoUpdater.once("update-downloaded", downloaded);
  autoUpdater.once("error", failed);
  try {
    autoUpdater.checkForUpdates();
    await raceWithTimeout(ready.promise, 120_000, "native macOS update verification");
  } finally {
    autoUpdater.off("update-downloaded", downloaded);
    autoUpdater.off("error", failed);
  }
}

type BootEngine = AppUpdater & { downloadedVersion?: string };
let engine: BootEngine | undefined;
export async function stageBeforeBoot(floor: string): Promise<RequiredResult> {
  if (!app.isPackaged) return "unsupported";
  if (process.platform === "win32") {
    if (process.env.PORTABLE_EXECUTABLE_FILE) return "unsupported";
    if (readPackagedMetadata(app.getAppPath()).distribution !== "installed") return "unsupported";
    engine ??= new BootWindowsUpdater();
  } else if (process.platform === "darwin") {
    if (!resolveMacSelfUpdateTarget()) return "unsupported";
    const metadata = readPackagedMetadata(app.getAppPath());
    engine ??= createBootMacUpdater(metadata.developerId);
  } else {
    return "unsupported";
  }
  engine.downloadedVersion = undefined;
  const downloaded = process.platform === "darwin"
    ? await downloadMacUpdateAtBoot(engine, floor)
    : await downloadRequired(engine, floor, () => true);
  if (!downloaded || !meetsFloor(engine.downloadedVersion, floor)) return "failed";
  if (process.platform === "darwin" && electronUpdater.MacUpdater && engine instanceof electronUpdater.MacUpdater) {
    await stageNativeMacUpdate();
  }
  // Updaters report synchronous handoff failures via the error event, not a return value.
  let failed = false;
  const onError = () => { failed = true; };
  engine.once("error", onError);
  try {
    engine.quitAndInstall(true, true);
    return failed ? "failed" : "installing";
  } finally {
    engine.off("error", onError);
  }
}
