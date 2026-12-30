import { IPC, type CanvasAnswer, type CanvasFileRequest, type CanvasFileResult, type CanvasImageRequest,
  type CanvasImportedItem, type CanvasImportRequest, type CanvasMediaOutput, type CanvasMediaRequest, type CanvasQuote, type CanvasRender, type CanvasTurn } from "@pi-desktop/shared";

export function createCanvasApi(invoke: <T>(channel: string, input?: unknown) => Promise<T>) {
  return {
    canvasAgent: (turn: CanvasTurn) => invoke<CanvasAnswer>(IPC.invoke.canvasAgent, turn),
    canvasStop: (turn: Pick<CanvasTurn, "sessionId" | "requestId">) => invoke<void>(IPC.invoke.canvasStop, turn),
    canvasDocument: (request: CanvasFileRequest) => invoke<CanvasFileResult>(IPC.invoke.canvasDocument, request),
    canvasImport: (request: CanvasImportRequest) => invoke<CanvasImportedItem[]>(IPC.invoke.canvasImport, request),
    canvasImage: (request: CanvasImageRequest) => invoke<CanvasMediaOutput>(IPC.invoke.canvasImage, request),
    canvasQuote: (request: CanvasMediaRequest) => invoke<CanvasQuote>(IPC.invoke.canvasQuote, request),
    canvasRender: (request: CanvasRender) => invoke<CanvasMediaOutput>(IPC.invoke.canvasRender, request),
    studioVideoModels: () => invoke<import("@pi-desktop/shared").CanvasVideoProfile[]>(IPC.invoke.studioVideoModels, "profiles"),
  };
}
