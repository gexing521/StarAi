import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "./logger";
import type { WindowsDistribution } from "./update-policy";

export function packagedUpdateProvider(resourcesPath: string | undefined): string | undefined {
  if (!resourcesPath) return undefined;
  try {
    const config = readFileSync(join(resourcesPath, "app-update.yml"), "utf8");
    return /^provider:[ \t]*(["']?)(github|generic)\1[ \t]*\r?$/m.exec(config)?.[2];
  } catch {
    return undefined;
  }
}

export function readPackagedMetadata(appPath: string, logger?: Logger): {
  distribution?: WindowsDistribution; developerId: boolean;
} {
  try {
    const metadata = JSON.parse(readFileSync(join(appPath, "package.json"), "utf8"));
    const dist = metadata.piDistribution;
    return {
      distribution: dist === "installed" || dist === "zip" || dist === "portable" ? dist : undefined,
      developerId: metadata.piMacUpdateSigning === "developer-id",
    };
  } catch (error) {
    if (!logger) throw error;
    logger.app("updater", "warn", "packaged update metadata unavailable", {
      data: { detail: String(error) },
    });
    return { developerId: false };
  }
}
