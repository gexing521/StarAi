import { app, BrowserWindow } from "electron";
import type { AppUpdater, ProgressInfo, UpdateInfo } from "electron-updater";
import { catalogs, resolveLocale } from "@pi-desktop/i18n";
import { downloadRequired, meetsFloor } from "./windows-required-update.ts";

const escapeText = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** No application preload, persistent renderer session or business IPC before admission. */
export async function downloadMacUpdateAtBoot(engine: AppUpdater, floor: string): Promise<boolean> {
  const locale = resolveLocale(app.getLocale());
  const copy = catalogs[locale].updates;
  const detail = copy.requiredDetail.replace("{{current}}", app.getVersion()).replace("{{minimum}}", floor);
  const window = new BrowserWindow({
    title: `${app.getName()} · ${copy.title}`, width: 480, height: 234, resizable: false,
    maximizable: false, fullscreenable: false, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: "mac-update-progress" },
  });
  // This is the only window before admission. Electron otherwise quits as
  // soon as it closes, before the retry dialog or installer can take over.
  const keepGateAlive = () => {};
  app.on("window-all-closed", keepGateAlive);
  const abort = new AbortController();
  const cancel = () => abort.abort();
  let lastPercent = -1;
  const showProgress = (percent: number) => {
    if (window.isDestroyed() || !Number.isFinite(percent)) return;
    const value = Math.round(Math.max(0, Math.min(100, percent)));
    if (value === lastPercent) return;
    lastPercent = value;
    window.setProgressBar(value / 100);
    const status = copy.downloading.replace("{{percent}}", String(value));
    void window.webContents.executeJavaScript(
      `document.querySelector('progress').value=${value};document.querySelector('[role=status]').textContent=${JSON.stringify(status)}`,
    ).catch(() => { if (!window.isDestroyed()) cancel(); });
  };
  const available = ({ version }: UpdateInfo) => { if (meetsFloor(version, floor)) showProgress(0); };
  const progress = ({ percent }: ProgressInfo) => showProgress(percent);
  try {
    window.once("closed", cancel);
    window.webContents.once("render-process-gone", cancel);
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", event => event.preventDefault());
    const html = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
      <style>
        :root{color-scheme:light dark;accent-color:AccentColor}
        body{margin:28px 32px;font:14px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;color:CanvasText;background:Canvas}
        h1{font-size:19px;line-height:1.25;margin:0 0 10px}p{margin:0;opacity:.8}
        [role=status]{margin-top:20px;font-size:13px;font-variant-numeric:tabular-nums}
        progress{display:block;margin-top:6px;width:100%;height:10px}
      </style></head><body><h1>${escapeText(copy.title)}</h1><p>${escapeText(detail)}</p>
      <div role="status" aria-live="polite">${escapeText(copy.checking)}</div>
      <progress max="100" aria-label="${escapeText(copy.title).replaceAll('"', '&quot;')}"></progress></body></html>`;
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    if (abort.signal.aborted) return false;
    engine.on("update-available", available);
    engine.on("download-progress", progress);
    return await downloadRequired(engine, floor, () => !abort.signal.aborted, abort.signal);
  } catch (error) {
    if (abort.signal.aborted) return false;
    throw error;
  } finally {
    engine.off("update-available", available);
    engine.off("download-progress", progress);
    window.off("closed", cancel);
    try {
      if (!window.isDestroyed()) {
        window.setProgressBar(-1);
        window.destroy();
      }
    } finally {
      // Electron can post window-all-closed after the native closed callback.
      await new Promise<void>(resolve => setImmediate(resolve));
      app.off("window-all-closed", keepGateAlive);
    }
  }
}
