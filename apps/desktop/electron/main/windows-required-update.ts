import type { AppUpdater } from "electron-updater";
import { isStableStarAiVersion, requiresStarAiUpdate } from "./star-ai-version-policy.ts";
import { raceWithTimeout } from "./update-timeout.ts";

export type RequiredResult = "unsupported" | "failed" | "installing" | "staged";

export function meetsFloor(version: string | undefined, floor: string): boolean {
  return isStableStarAiVersion(version) && isStableStarAiVersion(floor) && !requiresStarAiUpdate(version, floor);
}

/** Only use the packaged feed. The policy response is not an installer URL. */
export async function downloadRequired(
  engine: AppUpdater, floor: string, current: () => boolean, signal?: AbortSignal,
): Promise<boolean> {
  engine.allowPrerelease = false;
  engine.allowDowngrade = false;
  engine.autoDownload = false;
  engine.autoInstallOnAppQuit = false;
  const result = await raceWithTimeout(engine.checkForUpdates(), 20_000, "required update check", signal);
  if (!result?.isUpdateAvailable || !current() || !meetsFloor(result.updateInfo.version, floor)) {
    void result?.downloadPromise?.catch(() => undefined);
    return false;
  }
  // electron-updater coalesces downloads and validates the packaged feed's checksum.
  try {
    const transfer = result.downloadPromise ?? engine.downloadUpdate(signal ? result.cancellationToken : undefined);
    const paths = await raceWithTimeout(transfer, 15 * 60_000, "required update download", signal);
    return current() && paths.length > 0;
  } catch (error) {
    // A closed boot window or a timed-out transfer must not keep writing the
    // same pending ZIP while the user retries. Runtime downloads are shared.
    if (signal) result.cancellationToken?.cancel();
    throw error;
  }
}

export type RequiredController = {
  stageRequiredUpdate: (floor: string) => Promise<RequiredResult>;
  clearRequiredUpdate: () => void;
};

let active: RequiredController | undefined;
export function bindRequiredUpdater(controller: RequiredController) {
  active = controller;
}
export function clearRequiredUpdate() {
  active?.clearRequiredUpdate();
}

export async function stageWindowsUpdate(floor: string, running: boolean): Promise<RequiredResult> {
  if (process.platform !== "win32" && process.platform !== "darwin") return "unsupported";
  if (running) return active ? active.stageRequiredUpdate(floor) : "failed";
  const { stageBeforeBoot } = await import("./windows-update-boot.ts");
  return stageBeforeBoot(floor);
}
