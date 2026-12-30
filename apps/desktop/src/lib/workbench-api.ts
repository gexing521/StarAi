import { IPC, type CanvasVideoProfile } from "@pi-desktop/shared";

export function workbenchApi(invoke: <T>(channel: string, ...args: unknown[]) => Promise<T>) {
  return {
    workbenchGenerate: (id: string, payload: unknown) => invoke<unknown>(IPC.invoke.workbenchGenerate, { id, payload }),
    workbenchCancel: (id: string) => invoke<void>(IPC.invoke.workbenchCancel, id),
    studioVideoModels: () => invoke<CanvasVideoProfile[]>(IPC.invoke.studioVideoModels, "profiles"),
  };
}
