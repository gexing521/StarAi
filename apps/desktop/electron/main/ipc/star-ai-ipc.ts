import { IPC } from "@pi-desktop/shared";
import { starAiError } from "../star-ai-session";
import type { StarAiAccount } from "../star-ai-account";
import type { IpcRegistrar } from "./types";

import { canvasImageHandler, type CanvasHost } from "../services/canvas-image";

export function registerStarAiIpc(registrar: IpcRegistrar, account: StarAiAccount, getHost: CanvasHost) {
  const handle = (channel: string, run: (input?: unknown) => Promise<unknown>) => {
    registrar.handleWithEvent(channel, async (event, input) => {
      registrar.assertMainWindowSender(event);
      if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
        throw starAiError("PERMISSION_DENIED", "StarAI sign-in requires the main application window.");
      }
      return run(input);
    });
  };
  handle(IPC.invoke.canvasImage, canvasImageHandler(getHost, account));
  handle(IPC.invoke.starAiLogin, account.login);
  handle(IPC.invoke.starAiCatalog, account.catalog);
  handle(IPC.invoke.studioVideoModels, async () => account.videoModels()?.map(row => row.model) ?? []);
  handle(IPC.invoke.starAiActivate, account.activate);
  handle(IPC.invoke.starAiSetVideoModel, account.setVideoModel);
  handle(IPC.invoke.starAiLogout, account.logout);
  handle(IPC.invoke.starAiBalance, account.balance);
  handle(IPC.invoke.starAiTopUp, account.topUp);
}
