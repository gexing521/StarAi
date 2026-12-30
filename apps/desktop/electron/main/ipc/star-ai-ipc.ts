import { app, BrowserWindow, dialog } from "electron";
import { catalogs, resolveLocale } from "@pi-desktop/i18n";
import { canvasVideoProfiles, IPC } from "@pi-desktop/shared";
import { generateWorkbench, type WorkbenchApproval } from "../services/workbench-generation";
import { canvasMcp } from "../infinite-canvas-mcp";
import { bindCanvasSession, setCanvasView } from "../infinite-canvas-protocol";
import type { SessionSummary } from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";
import { starAiError } from "../star-ai-session";
import type { StarAiAccount } from "../star-ai-account";
import type { IpcRegistrar } from "./types";

async function confirmGeneration(window: BrowserWindow, request: WorkbenchApproval, signal: AbortSignal) {
  if (window.isDestroyed() || signal.aborted) return false;
  const { drama, common } = catalogs[resolveLocale(app.getLocale())];
  const unit = request.unit === "second" ? drama.perSecond : drama.perRequest;
  const rate = request.price ? unit.replace("{{price}}", request.price) : drama.canvasBilling;
  const result = await dialog.showMessageBox(window, {
    type: "question", message: drama.canvasApprove,
    detail: `${request.model} · ${rate}\n${request.description.slice(0, 360)}`.trim(),
    buttons: [common.cancel, drama.canvasRun], defaultId: 0, cancelId: 0, signal,
  });
  return result.response === 1;
}

export function registerStarAiIpc(registrar: IpcRegistrar, account: StarAiAccount, getHost: () => HostProcess | null) {
  const handle = (channel: string, run: (input: unknown, window: BrowserWindow) => Promise<unknown>) => {
    registrar.handleWithEvent(channel, async (event, input) => {
      registrar.assertMainWindowSender(event);
      if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
        throw starAiError("PERMISSION_DENIED", "StarAI sign-in requires the main application window.");
      }
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window) throw starAiError("PERMISSION_DENIED", "Application window unavailable.");
      return run(input, window);
    });
  };
  const profiles = () => canvasVideoProfiles(account.videoModels());
  handle(IPC.invoke.starAiLogin, account.login);
  handle(IPC.invoke.starAiCatalog, account.catalog);
  handle(IPC.invoke.workbenchView, async (input, window) => setCanvasView(input, window.webContents));
  handle(IPC.invoke.workbenchBind, async (input, window) => bindCanvasSession(input, window.webContents, async id => {
    const host = getHost();
    if (!host) return null;
    const { session } = await host.call<{ session?: SessionSummary }>("session.get", { id, messageLimit: 1 });
    return getHost() === host ? session : null;
  }));
  const pending = new Map<string, () => void>();
  handle(IPC.invoke.workbenchGenerate, async (input, window) => {
    const { id, payload } = (input ?? {}) as { id?: unknown; payload?: unknown };
    if (typeof id !== "string" || !/^[\da-f-]{36}$/.test(id) || pending.has(id) || pending.size >= 4) {
      throw starAiError("INVALID_ARGUMENT", "Invalid or duplicate workbench request.");
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    const contents = window.webContents;
    contents.once("destroyed", abort);
    contents.once("render-process-gone", abort);
    // Another page can load its own child frames while the editor is hidden.
    const onNavigation = (event: Electron.WebContentsDidStartNavigationEventParams) => {
      if (event.isMainFrame && !event.isSameDocument) abort();
    };
    contents.on("did-start-navigation", onNavigation);
    // A turn or renderer request may withdraw pending work. Once a media
    // submission starts, keep polling for the original editor until teardown.
    let submitted = false;
    const withdraw = () => { if (!submitted) abort(); };
    pending.set(id, withdraw);
    const { signal } = controller;
    let turn: AbortSignal | undefined;
    try {
      const agent = await canvasMcp.claimGeneration(payload, signal);
      turn = agent?.signal;
      turn?.throwIfAborted();
      turn?.addEventListener("abort", withdraw, { once: true });
      return await generateWorkbench(account, payload, agent?.approve ?? (details => confirmGeneration(window, details, signal)),
        signal, () => { submitted = true; });
    } catch (error) {
      if (!submitted && (signal.aborted || (error instanceof Error && error.name === "AbortError"))) return { cancelled: true };
      throw error;
    } finally {
      turn?.removeEventListener("abort", withdraw);
      pending.delete(id);
      contents.off("destroyed", abort);
      contents.off("render-process-gone", abort);
      contents.off("did-start-navigation", onNavigation);
    }
  });
  handle(IPC.invoke.workbenchSettled, id => canvasMcp.generationSettled(id));
  handle(IPC.invoke.workbenchCancel, async id => { if (typeof id === "string") pending.get(id)?.(); });
  handle(IPC.invoke.studioVideoModels, async input => input === "profiles" ? profiles() : account.videoModels()?.map(row => row.model) ?? []);
  handle(IPC.invoke.starAiActivate, account.activate);
  handle(IPC.invoke.starAiSetVideoModel, account.setVideoModel);
  handle(IPC.invoke.starAiLogout, account.logout);
  handle(IPC.invoke.starAiBalance, account.balance);
  handle(IPC.invoke.starAiTopUp, account.topUp);
}
