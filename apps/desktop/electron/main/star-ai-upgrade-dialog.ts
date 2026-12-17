import { app, dialog, powerMonitor, shell } from "electron";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { catalogs, resolveLocale } from "@pi-desktop/i18n";
import { refreshMinimum, requiresStarAiUpdate, runStarAiUpgradeGate, STARAI_DOWNLOAD_URL, type StarAiUpgradeGateOptions } from "./star-ai-version-policy";
import { setUpgradeNotice } from "./star-ai-task-admission.ts";
import { clearRequiredUpdate, stageWindowsUpdate } from "./windows-required-update.ts";

/** Storage preparation has already created the installation's userData directory. */
export async function checkInstalledStarAiVersion(): Promise<boolean | "installing"> {
  await app.whenReady();
  const version = app.getVersion();
  const cache = join(app.getPath("userData"), "starai-minimum-version");
  const copy = catalogs[resolveLocale(app.getLocale())];
  const detail = (floor: string) => copy.updates.requiredDetail.replace("{{current}}", version).replace("{{minimum}}", floor);
  let running = false;
  let saved: string | undefined;
  const options: StarAiUpgradeGateOptions = {
    version,
    platform: process.platform,
    // Node fetch does not use Electron's authenticated session or app User-Agent.
    fetch,
    readMinimumVersion() {
      try {
        saved = readFileSync(cache, "utf8");
        return saved;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw error;
      }
    },
    writeMinimumVersion(minimum) {
      if (saved === minimum) return;
      const temp = `${cache}.${process.pid}.tmp`;
      writeFileSync(temp, minimum, { mode: 0o600 });
      renameSync(temp, cache);
      saved = minimum;
    },
    async showRequiredDialog(minimum, isCurrent = () => true) {
      let result;
      try {
        result = await stageWindowsUpdate(minimum, running);
      } catch (error) {
        options.reportError(error);
        result = "failed";
      }
      if (!isCurrent() || result === "staged") return "quit";
      if (result === "installing") return "installing";
      if (result === "failed") {
        const retry = await dialog.showMessageBox({
          type: "warning", title: app.getName(), message: detail(minimum),
          buttons: [copy.updates.retry, running ? copy.common.close : copy.tray.quit],
          defaultId: 0, cancelId: 1, noLink: true,
        });
        return retry.response === 0 ? "retry" : "quit";
      }
      const { response } = await dialog.showMessageBox({
        type: "warning",
        title: app.getName(),
        message: detail(minimum),
        buttons: [copy.updates.viewRelease, copy.updates.retry, running ? copy.common.close : copy.tray.quit],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      });
      return response === 0 ? "download" : response === 1 ? "retry" : "quit";
    },
    openDownloadPage: () => shell.openExternal(STARAI_DOWNLOAD_URL),
    reportError: (error) => console.warn("StarAI version check:", error instanceof Error ? error.message : String(error)),
  };
  const admission = await runStarAiUpgradeGate(options);
  if (admission !== true) return admission;
  running = true;
  watchMinimum(options, detail);
  return true;
}

function watchMinimum(options: StarAiUpgradeGateOptions, detail: (floor: string) => string) {
  let stopped = false;
  let checking = false;
  let generation = 0;
  let minimum = "";
  let lastCheck = Date.now();

  async function notify(floor: string, revision: number) {
    const isCurrent = () => !stopped && generation === revision;
    try {
      const action = await options.showRequiredDialog(floor, isCurrent);
      if (!isCurrent()) return;
      if (action === "download") await options.openDownloadPage();
      if (action === "retry") void check(true);
    } catch (error) {
      options.reportError(error);
    }
  }

  async function check(retry = false) {
    if (stopped || checking) return;
    checking = true;
    lastCheck = Date.now();
    try {
      const next = await refreshMinimum(options, minimum);
      if (stopped) return;
      const changed = next !== minimum;
      minimum = next;
      const required = requiresStarAiUpdate(options.version, next);
      setUpgradeNotice(required ? detail(next) : "");
      if (changed) generation++;
      if (!required && changed) clearRequiredUpdate();
      if (required && (changed || retry)) void notify(next, generation);
    } finally {
      checking = false;
    }
  }

  // Coalesce focus storms (including focus restored after a native dialog).
  const foreground = () => {
    const elapsed = Date.now() - lastCheck;
    if (elapsed < 0 || elapsed >= 15_000) void check();
  };
  const resume = () => { void check(); };
  const timer = setInterval(resume, 5 * 60_000);
  app.on("browser-window-focus", foreground);
  app.on("activate", foreground);
  powerMonitor.on("resume", resume);
  app.once("will-quit", () => {
    stopped = true;
    clearInterval(timer);
    powerMonitor.off("resume", resume);
    app.off("browser-window-focus", foreground);
    app.off("activate", foreground);
  });
}
