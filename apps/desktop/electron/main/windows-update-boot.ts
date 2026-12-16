import { readPackagedMetadata } from "./update-metadata.ts";
import { app } from "electron";
import electronUpdater from "electron-updater";
import { relocateUpdateCacheBasePath, resolveUpdateCacheOverride, UPDATE_CACHE_DIR_ENV } from "./update-cache";
import { downloadRequired, meetsFloor, type RequiredResult } from "./windows-required-update.ts";

// No business services or user settings are available before startup admission.
// Keep this instance isolated from the normal updater if the policy rolls back.
class BootUpdater extends electronUpdater.NsisUpdater {
  downloadedVersion?: string;
  constructor() {
    super();
    const directory = resolveUpdateCacheOverride(process.env[UPDATE_CACHE_DIR_ENV]);
    if (directory) relocateUpdateCacheBasePath(this.app, directory);
    this.on("update-downloaded", (info) => { this.downloadedVersion = info.version; });
    this.on("error", (error) => console.warn("Required update failed:", error.message));
  }
}

let engine: BootUpdater | undefined;
export async function stageBeforeBoot(floor: string): Promise<RequiredResult> {
  if (!app.isPackaged || process.platform !== "win32" || process.env.PORTABLE_EXECUTABLE_FILE) return "unsupported";
  if (readPackagedMetadata(app.getAppPath()).distribution !== "installed") return "unsupported";
  engine ??= new BootUpdater();
  if (!await downloadRequired(engine, floor, () => true) || !meetsFloor(engine.downloadedVersion, floor)) return "failed";
  // NSIS reports synchronous handoff failures via the error event, not a return value.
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
