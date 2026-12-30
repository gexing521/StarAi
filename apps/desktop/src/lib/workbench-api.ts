import { IPC, type CanvasVideoProfile } from "@pi-desktop/shared";

export function workbenchApi(invoke: <T>(channel: string, ...args: unknown[]) => Promise<T>) {
  return {
    workbenchView: (view: { sessionId: string | null; projectPath: string | null } | null) =>
      invoke<string | null>(IPC.invoke.workbenchView, view),
    onWorkbenchStopped: (listener: (id: string) => void) =>
      window.piDesktop?.on?.(IPC.event.workbenchStopped, value => { if (typeof value === "string") listener(value); }) ?? (() => undefined),
    workbenchGenerate: (id: string, payload: unknown) => invoke<unknown>(IPC.invoke.workbenchGenerate, { id, payload }),
    workbenchCancel: (id: string) => invoke<void>(IPC.invoke.workbenchCancel, id),
    studioVideoModels: () => invoke<CanvasVideoProfile[]>(IPC.invoke.studioVideoModels, "profiles"),
  };
}
