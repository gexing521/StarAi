import { app, BrowserWindow } from "electron";
import { defaultDataDir, hasSingleInstanceLock, singleInstanceRequired } from "./installation";
import { registerPluginSchemes } from "./plugin-schemes";
import { checkInstalledStarAiVersion } from "./star-ai-upgrade-dialog";
import { prepareStorage } from "./storage/bootstrap";

// Do not top-level-await Electron readiness: module evaluation gates the ready event.
if (hasSingleInstanceLock) {
  // Electron requires scheme privileges before ready, including on a gated boot.
  registerPluginSchemes();
  let booted = false;
  app.on("second-instance", () => {
    if (booted) return;
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
  });
  void prepareStorage(defaultDataDir, !singleInstanceRequired)
    .then(async () => {
      const admission = !app.isPackaged || await checkInstalledStarAiVersion();
      if (admission !== true) {
        // On successful handoff electron-updater emits before-quit-for-update and quits.
        if (admission !== "installing") app.quit();
        return;
      }
      // No business windows, IPC or activation handlers exist before admission.
      booted = true;
      await import("./index");
    })
    .catch((error: unknown) => {
      console.error("Application startup failed", error instanceof Error ? error.message : String(error));
      app.exit(1);
    });
}
