import { IPC, type CanvasVideoProfile, type WorkbenchBinding, type WorkbenchTarget, type WorkbenchView } from "@pi-desktop/shared";

export function workbenchApi(invoke: <T>(channel: string, ...args: unknown[]) => Promise<T>) {
  return {
    workbenchView: (view: WorkbenchView | null) =>
      invoke<string | null>(IPC.invoke.workbenchView, view),
    workbenchBind: (binding: WorkbenchBinding) => invoke<boolean>(IPC.invoke.workbenchBind, binding),
    onWorkbenchTarget: (listener: (target: WorkbenchTarget) => void) =>
      window.piDesktop?.on?.(IPC.event.workbenchTarget, value => listener(value as WorkbenchTarget)) ?? (() => undefined),
    onWorkbenchStopped: (listener: (id: string) => void) =>
      window.piDesktop?.on?.(IPC.event.workbenchStopped, value => { if (typeof value === "string") listener(value); }) ?? (() => undefined),
    workbenchGenerate: (id: string, payload: unknown) => invoke<unknown>(IPC.invoke.workbenchGenerate, { id, payload }),
    workbenchSettled: (id: string) => invoke<void>(IPC.invoke.workbenchSettled, id),
    workbenchCancel: (id: string) => invoke<void>(IPC.invoke.workbenchCancel, id),
    studioVideoModels: () => invoke<CanvasVideoProfile[]>(IPC.invoke.studioVideoModels, "profiles"),
  };
}
