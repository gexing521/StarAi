export const STARAI_VERSION_CHECK_URL = "https://starlinkaisite.com/api/starai/version-check";
export const STARAI_DOWNLOAD_URL = "https://starlinkaisite.com/download";
const CHECK_TIMEOUT_MS = 8_000;

type GateAction = "download" | "retry" | "quit";
export type StarAiUpgradeGateOptions = {
  version: string;
  platform: string;
  fetch: typeof fetch;
  readMinimumVersion: () => string;
  writeMinimumVersion: (minimum: string) => void;
  showRequiredDialog: (minimum: string) => Promise<GateAction>;
  openDownloadPage: () => Promise<void>;
  reportError: (error: unknown) => void;
};

/** Only stable releases can be minimum-supported versions. */
export function isStableStarAiVersion(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 32) return false;
  return /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)
    && value.split(".").every((part) => Number.isSafeInteger(Number(part)));
}

export function requiresStarAiUpdate(version: string, minimum: string): boolean {
  if (!isStableStarAiVersion(version) || !isStableStarAiVersion(minimum)) return false;
  const current = version.split(".").map(Number);
  const required = minimum.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (current[index] !== required[index]) return current[index]! < required[index]!;
  }
  return false;
}

/** Runs before the application composition root, so activation cannot bypass the gate. */
export async function runStarAiUpgradeGate(options: StarAiUpgradeGateOptions): Promise<boolean> {
  if (!isStableStarAiVersion(options.version)
      || !["darwin", "win32", "linux"].includes(options.platform)) return true;
  let minimum = "";
  try {
    const cached = options.readMinimumVersion();
    if (isStableStarAiVersion(cached)) minimum = cached;
  } catch (error) {
    options.reportError(error);
  }

  for (;;) {
    try {
      const response = await options.fetch(STARAI_VERSION_CHECK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: options.version, platform: options.platform }),
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`StarAI version check failed (${response.status}).`);
      const body = await response.json();
      const data = body?.data;
      if (body?.success !== true || !data
          || !(data.minimum_version === "" || isStableStarAiVersion(data.minimum_version))
          || typeof data.update_required !== "boolean"
          || data.update_required !== requiresStarAiUpdate(options.version, data.minimum_version)) {
        throw new Error("Invalid StarAI version policy response.");
      }
      minimum = data.minimum_version;
      try {
        options.writeMinimumVersion(minimum);
      } catch (error) {
        options.reportError(error);
      }
    } catch (error) {
      options.reportError(error);
    }
    if (!requiresStarAiUpdate(options.version, minimum)) return true;

    const action = await options.showRequiredDialog(minimum);
    if (action === "quit") return false;
    if (action === "download") {
      try {
        await options.openDownloadPage();
      } catch (error) {
        options.reportError(error);
      }
      // The installed binary is still obsolete, even after opening the browser.
      // Keep the dialog available for download failures and policy rollback.
    }
  }
}
