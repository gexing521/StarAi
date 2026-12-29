import { IPC } from "@pi-desktop/shared";
import { starAiError } from "../star-ai-session";
import type { StarAiAccount } from "../star-ai-account";
import type { IpcRegistrar } from "./types";

import { canvasImageHandler } from "../services/canvas-image";
import { canvasDocumentHandler, type CanvasHost } from "../services/canvas-project";
import { canvasAgentHandlers, type CanvasRuntime } from "../services/canvas-agent";
import { canvasMediaHandlers } from "../services/canvas-media";

export function registerStarAiIpc(registrar: IpcRegistrar, account: StarAiAccount, getHost: CanvasHost, runtime: CanvasRuntime) {
  const handle = (channel: string, run: (input?: unknown) => Promise<unknown>) => {
    registrar.handleWithEvent(channel, async (event, input) => {
      registrar.assertMainWindowSender(event);
      if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
        throw starAiError("PERMISSION_DENIED", "StarAI sign-in requires the main application window.");
      }
      return run(input);
    });
  };
  const busy = new Set<string>();
  const agent = canvasAgentHandlers(getHost, runtime);
  const media = canvasMediaHandlers(getHost, account, runtime.dataDir, busy);
  handle(IPC.invoke.canvasAgent, agent.send);
  handle(IPC.invoke.canvasStop, agent.stop);
  handle(IPC.invoke.canvasDocument, canvasDocumentHandler(getHost));
  handle(IPC.invoke.canvasQuote, media.quote);
  handle(IPC.invoke.canvasRender, media.render);
  handle(IPC.invoke.canvasImage, canvasImageHandler(getHost, account, busy));
  handle(IPC.invoke.starAiLogin, account.login);
  handle(IPC.invoke.starAiCatalog, account.catalog);
  handle(IPC.invoke.studioVideoModels, async () => account.videoModels()?.map(row => row.model) ?? []);
  handle(IPC.invoke.starAiActivate, account.activate);
  handle(IPC.invoke.starAiSetVideoModel, account.setVideoModel);
  handle(IPC.invoke.starAiLogout, account.logout);
  handle(IPC.invoke.starAiBalance, account.balance);
  handle(IPC.invoke.starAiTopUp, account.topUp);
}
