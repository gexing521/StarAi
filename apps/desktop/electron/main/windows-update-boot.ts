import { packagedUpdateProvider, readPackagedMetadata } from "./update-metadata.ts";
import { app } from "electron";
import electronUpdater from "electron-updater";
import type { AppUpdater } from "electron-updater";
import { downloadMacUpdateAtBoot } from "./mac-update-progress.ts";
import { AdhocMacUpdater, resolveMacSelfUpdateTarget } from "./mac-adhoc-updater.ts";
import { relocateUpdateCacheBasePath, resolveUpdateCacheOverride, UPDATE_CACHE_DIR_ENV } from "./update-cache";
import { downloadRequired, meetsFloor, type RequiredResult } from "./windows-required-update.ts";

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

class BootMacUpdater extends AdhocMacUpdater {
  downloadedVersion?: string;
  constructor(developerId: boolean) {
    const directory = resolveUpdateCacheOverride(process.env[UPDATE_CACHE_DIR_ENV]);
    super({ baseCachePath: directory, target: resolveMacSelfUpdateTarget() });
    if (!developerId && packagedUpdateProvider(process.resourcesPath) === "generic") {
      this.channel = "manual";
      this.allowDowngrade = false;
    }
    this.on("update-downloaded", (info) => { this.downloadedVersion = info.version; });
    this.on("error", (error) => console.warn("Required macOS update failed:", error.message));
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
    engine ??= new BootMacUpdater(metadata.developerId);
  } else {
    return "unsupported";
  }
  engine.downloadedVersion = undefined;
  const downloaded = process.platform === "darwin"
    ? await downloadMacUpdateAtBoot(engine, floor)
    : await downloadRequired(engine, floor, () => true);
  if (!downloaded || !meetsFloor(engine.downloadedVersion, floor)) return "failed";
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
