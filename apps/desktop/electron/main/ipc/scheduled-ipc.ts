import { IPC } from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";
import type { IpcRegistrar } from "./types";
import { executeScheduledTask, type DispatchGroup } from "../runtime/scheduled-runner";

export type ScheduledIpcDependencies = {
  registrar: IpcRegistrar;
  getHost: () => HostProcess | null;
  scheduledRunsBySession: Map<string, string>;
  dispatchGroup: DispatchGroup;
  invoke: (channel: string, args: readonly unknown[]) => Promise<unknown>;
  isQuitting: () => boolean;
};

export function registerScheduledIpc({
  registrar,
  getHost,
  scheduledRunsBySession,
  dispatchGroup,
  invoke,
  isQuitting,
}: ScheduledIpcDependencies): void {
  // The Scheduled workspace renders one task's own history and one newest run
  // per task for the column, so the caller may scope or summarize the read. The
  // host owns the 1..200 bound and the default, so the request only forwards a
  // validated shape.
  registrar.handle(
    IPC.invoke.scheduledListRuns,
    async (options: { taskId?: unknown; limit?: unknown; latestPerTask?: unknown } = {}) => {
      const host = getHost();
      if (!host) throw new Error("host unavailable");
      const taskId = typeof options?.taskId === "string" ? options.taskId.trim() : "";
      const limit = options?.limit === undefined ? undefined : options.limit;
      if (limit !== undefined && (typeof limit !== "number" || !Number.isFinite(limit))) {
        throw new Error("invalid scheduled run limit");
      }
      return host.call("scheduled.listRuns", {
        ...(options?.latestPerTask === true ? { latestPerTask: true } : {}),
        ...(taskId ? { taskId } : {}),
        ...(limit === undefined ? {} : { limit: Math.trunc(limit) }),
      });
    },
  );
  const execute = async (id: string, automatic: boolean, prepareOnly = false) => {
    if (typeof id !== "string" || typeof automatic !== "boolean") throw new Error("invalid task request");
    const host = getHost();
    if (!host) throw new Error("host unavailable");
    return executeScheduledTask({
      host, id, automatic, runs: scheduledRunsBySession,
      isCurrent: () => !isQuitting() && getHost() === host,
      dispatchGroup,
      // The legacy run endpoint prepares direct prompts for the caller. Group
      // runs must always be bound to a specific orchestrator turn here.
      prompt: async (sessionId, content) => {
        if (!prepareOnly) await invoke(IPC.invoke.agentPrompt, [{ sessionId, content }]);
      },
    });
  };
  registrar.handle(IPC.invoke.scheduledExecute, (id: string, automatic = false) => execute(id, automatic));
  registrar.handle(IPC.invoke.scheduledRun, (id: string) => execute(id, false, true));
  const handle = (channel: string, fn: (...args: any[]) => Promise<any>) => {
    registrar.handle(channel, async (...args) => fn(getHost(), ...args));
  };

  handle(IPC.invoke.scheduledList, async (host: HostProcess | null) => {
    if (!host) throw new Error("host unavailable");
    return host.call("scheduled.list");
  });
  handle(IPC.invoke.scheduledCreate, async (host: HostProcess | null, input: any = {}) => {
    if (!host) throw new Error("host unavailable");
    const prompt = String(input.prompt || "").trim();
    if (!prompt) throw new Error("prompt required");
    return host.call("scheduled.create", { ...input, prompt });
  });
  handle(IPC.invoke.scheduledUpdate, async (host: HostProcess | null, input: any = {}) => {
    if (!host) throw new Error("host unavailable");
    return host.call("scheduled.update", input);
  });
  handle(IPC.invoke.scheduledDelete, async (host: HostProcess | null, id: string) => {
    if (!host) throw new Error("host unavailable");
    return host.call("scheduled.delete", { id });
  });
}
