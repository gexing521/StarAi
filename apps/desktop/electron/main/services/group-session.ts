import { employeeProfileFromSubagentRecord, type SessionDetail, type UserSubagentRecord } from "@pi-desktop/shared";
import type { KnowledgeHostClient } from "./employee-knowledge-service.ts";
import type { LoadedEmployee } from "./group-employee-turn.ts";

/** How long a new group action waits for a stopping run to persist its partial replies. */
export const RUN_SETTLE_TIMEOUT_MS = 2000;

export function invalidArgument(message: string): Error {
  return Object.assign(new Error(message), { errorCode: "INVALID_ARGUMENT" });
}

export function groupBusyError(): Error {
  return Object.assign(new Error("The group is still replying"), { errorCode: "AGENT_BUSY" });
}

/** Wait for a stopping run to persist, at most `ms`. The timer never outlives the wait. */
export async function settleWithin(settled: Promise<void> | undefined, ms: number, signal?: AbortSignal): Promise<void> {
  if (!settled) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    await Promise.race([settled, new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
      onAbort = resolve;
      signal?.addEventListener("abort", onAbort, { once: true });
    })]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Read the group's recent window. `around` centers it on one message and
 * keeps that message's full text, which a regenerated reply must restore.
 */
export async function loadGroupSession(host: KnowledgeHostClient, sessionId: string, around?: string) {
  const { session } = await host.call<{ session?: SessionDetail | null }>("session.get", {
    id: sessionId, messageLimit: 60, contentLimit: 64 * 1024, ...(around ? { messageAround: around } : {}),
  });
  if (!session) throw new Error(`Group session not found: ${sessionId}`);
  if (session.sessionKind !== "group" || !session.groupConfig) throw new Error("Target session is not a group chat");
  return session;
}

/** Read member profiles and bodies in member order. A deleted or unreadable member is skipped. */
export async function loadGroupMembers(host: KnowledgeHostClient, memberIds: readonly string[]): Promise<LoadedEmployee[]> {
  const rows = await Promise.all(memberIds.map(async (id): Promise<LoadedEmployee | null> => {
    try {
      const res = await host.call<{ subagent?: UserSubagentRecord | null; body?: string }>("agents.read", { id });
      return res?.subagent ? { profile: employeeProfileFromSubagentRecord(res.subagent), body: res.body ?? "" } : null;
    } catch {
      return null;
    }
  }));
  return rows.filter((row): row is LoadedEmployee => row !== null);
}
