import { employeeProfileFromSubagentRecord, isActiveInProject, type SessionDetail, type UserSubagentRecord } from "@pi-desktop/shared";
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

/** Load enough previous pages for the latest request and its cue context.
 * Respect physical page cursors: replacement rows can make a page shorter. */
export async function loadRelaySession(host: KnowledgeHostClient, sessionId: string, signal: AbortSignal, around?: string) {
  const tail = await loadGroupSession(host, sessionId, around);
  signal.throwIfAborted();
  const pages = [tail.messages];
  let page = tail;
  let found = false;
  while (page.hasMoreBefore) {
    const before = page.messageStart;
    if (!before || before < 0) throw invalidArgument("Invalid group history cursor");
    const end = around && page === tail ? page.messages.findIndex(m => m.id === around) : page.messages.length;
    const index = page.messages.slice(0, end).findLastIndex(m => m.role === "user" && !m.parentToolCallId);
    if (found || index >= 40) break;
    found = index >= 0;
    const { session } = await host.call<{ session?: SessionDetail }>("session.get", {
      id: sessionId, messageBefore: before, messageLimit: 60, contentLimit: 64 * 1024,
    });
    signal.throwIfAborted();
    if (!session || session.id !== sessionId || session.messageStart == null || session.messageStart >= before) {
      throw invalidArgument("The group history changed while loading");
    }
    pages.push(session.messages);
    page = session;
  }
  if (pages.length === 1) return tail;
  const messages = [...new Map(pages.reverse().flat().map(m => [m.id, m])).values()];
  return { ...tail, messages, messageStart: page.messageStart, hasMoreBefore: page.hasMoreBefore };
}

/** Truncate from an edited user message and reload the session with revision metadata. */
export async function truncateGroupRevision(
  host: KnowledgeHostClient,
  sessionId: string,
  truncateFromMessageId: string,
  signal: AbortSignal,
): Promise<{
  session: SessionDetail;
  revisionMeta?: { rootUserId: string; revisionCount: number; activeRevision: number };
}> {
  signal.throwIfAborted();
  const truncated = await host.call<{
    revision?: { rootUserId?: string; revisionCount?: number; activeRevision?: number } | null;
  }>("session.truncateFrom", { sessionId, fromMessageId: truncateFromMessageId });
  const rev = truncated?.revision;
  const revisionMeta = rev?.rootUserId && typeof rev.revisionCount === "number" && typeof rev.activeRevision === "number"
    ? { rootUserId: rev.rootUserId, revisionCount: rev.revisionCount, activeRevision: rev.activeRevision }
    : undefined;
  return { session: await loadGroupSession(host, sessionId), revisionMeta };
}

/** Read member profiles and bodies in member order. A deleted or unreadable member is skipped. */
export async function loadGroupMembers(host: KnowledgeHostClient, memberIds: readonly string[], scope?: { projectPath?: string }): Promise<LoadedEmployee[]> {
  const rows = await Promise.all(memberIds.map(async (id): Promise<LoadedEmployee | null> => {
    try {
      const res = await host.call<{ subagent?: UserSubagentRecord | null; body?: string }>("agents.read", { id });
      if (scope && (!res?.subagent || res.subagent.id !== id || !isActiveInProject(res.subagent, scope.projectPath))) return null;
      return res?.subagent ? { profile: employeeProfileFromSubagentRecord(res.subagent), body: res.body ?? "" } : null;
    } catch {
      return null;
    }
  }));
  return rows.filter((row): row is LoadedEmployee => row !== null);
}
