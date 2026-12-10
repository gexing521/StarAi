import { app, dialog, shell } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { catalogs, resolveLocale } from "@pi-desktop/i18n";
import { runStarAiUpgradeGate, STARAI_DOWNLOAD_URL } from "./star-ai-version-policy";

/** Storage preparation has already created the installation's userData directory. */
export async function checkInstalledStarAiVersion(): Promise<boolean> {
  await app.whenReady();
  const version = app.getVersion();
  const cache = join(app.getPath("userData"), "starai-minimum-version");
  const copy = catalogs[resolveLocale(app.getLocale())];
  return runStarAiUpgradeGate({
    version,
    platform: process.platform,
    // Node fetch does not use Electron's authenticated session or app User-Agent.
    fetch,
    readMinimumVersion() {
      try { return readFileSync(cache, "utf8"); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw error;
      }
    },
    writeMinimumVersion(minimum) {
      const temp = `${cache}.${process.pid}.tmp`;
      writeFileSync(temp, minimum, { mode: 0o600 });
      renameSync(temp, cache);
    },
    async showRequiredDialog(minimum) {
      const { response } = await dialog.showMessageBox({
        type: "warning",
        title: app.getName(),
        message: copy.updates.requiredDetail.replace("{{current}}", version).replace("{{minimum}}", minimum),
        buttons: [copy.updates.viewRelease, copy.updates.retry, copy.tray.quit],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      });
      return response === 0 ? "download" : response === 1 ? "retry" : "quit";
    },
    openDownloadPage: () => shell.openExternal(STARAI_DOWNLOAD_URL),
    reportError: (error) => console.warn("StarAI version check:", error instanceof Error ? error.message : String(error)),
  });
}
