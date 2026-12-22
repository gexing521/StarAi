import type { EmployeeProfile, GroupChatConfig, GroupRunState, SessionDetail } from "@pi-desktop/shared";
import { loadGroupMembers, loadGroupSession } from "./group-session.ts";
import { legacyWaitReview } from "./group-wait-review.ts";
import type { KnowledgeHostClient } from "./employee-knowledge-service.ts";
import { latestRequestIndex, resumeConfigKey, type GroupResume } from "./group-resume.ts";
import { normalizeGroupChatConfig } from "@pi-desktop/shared";
import { GroupToolQueue, GroupToolRun, type GroupToolStateSnapshot } from "./group-tools.ts";

export type PersistedGroupRunStatus = "running" | "paused" | "waiting" | "completed" | "failed" | "stopped";
export type PersistedWaitingOwner = { lastId: string; owner: string; configKey: string };

export type SerializedGroupResume = Omit<GroupResume, "tools">;

export type GroupRunLedgerRecord = {
  sessionId: string;
  runId: string;
  seq: number;
  status: PersistedGroupRunStatus;
  requestId?: string | null;
  configKey: string;
  state: GroupRunState;
  resume?: SerializedGroupResume | null;
  waiting?: PersistedWaitingOwner | null;
  toolState?: GroupToolStateSnapshot | null;
  updatedAt?: number;
};

export function serializeGroupResume(resume: GroupResume | undefined): {
  resume?: SerializedGroupResume;
  toolState?: GroupToolStateSnapshot;
} {
  if (!resume) return {};
  const { tools, ...rest } = resume;
  return {
    resume: rest,
    ...(tools ? { toolState: tools.snapshot() } : {}),
  };
}

export function deserializeGroupResume(
  raw: SerializedGroupResume | null | undefined,
  toolState: GroupToolStateSnapshot | null | undefined,
  queue: GroupToolQueue,
): GroupResume | undefined {
  if (!raw || typeof raw !== "object" || typeof raw.requestId !== "string" || typeof raw.configKey !== "string") {
    return undefined;
  }
  if (typeof raw.round !== "number" || !Array.isArray(raw.spokenInRound) || !Array.isArray(raw.alreadySpokenIds)) {
    return undefined;
  }
  return {
    ...raw,
    mentionedEmployeeIds: Array.isArray(raw.mentionedEmployeeIds) ? raw.mentionedEmployeeIds : [],
    spokenInRound: [...raw.spokenInRound],
    alreadySpokenIds: [...raw.alreadySpokenIds],
    handoffIds: Array.isArray(raw.handoffIds) ? [...raw.handoffIds] : [],
    intended: Array.isArray(raw.intended) ? [...raw.intended] : [],
    ...(toolState ? { tools: new GroupToolRun(queue, toolState) } : {}),
  };
}

/** A persisted error reply is not a successful turn, even without a routing exception. */
export function groupRunFailed(state: GroupRunState): boolean {
  return state.notice === "runFailed" || state.notice === "regenerateFailed" ||
    (Boolean(state.failedSpeakerIds?.length) && !state.completedSpeakerIds?.length) ||
    Boolean(state.tasks?.some(task => task.status === "failed" ||
      (task.status === "blocked" && task.note !== "awaitingUser")));
}

export function ledgerStatusForRun(
  state: GroupRunState,
  hasResume: boolean,
  hasWaiting: boolean,
): PersistedGroupRunStatus {
  if (state.running) return "running";
  if (hasWaiting || state.notice === "awaitingUser") return "waiting";
  if (hasResume || state.resumable) return "paused";
  if (state.notice === "stopped") return "stopped";
  if (groupRunFailed(state)) return "failed";
  return "completed";
}

function isLedgerRecord(value: unknown): value is GroupRunLedgerRecord {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<GroupRunLedgerRecord>;
  return typeof row.sessionId === "string"
    && typeof row.runId === "string"
    && typeof row.seq === "number"
    && typeof row.status === "string"
    && typeof row.configKey === "string"
    && Boolean(row.state && typeof row.state === "object");
}

function isUnsupportedRpc(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /unknown method|not found|method not found/i.test(msg);
}

/**
 * Thin SQLite-backed run ledger client. Gracefully degrades to a no-op when
 * running against minimal mock hosts that do not expose `groupRuns.*`.
 */
export async function saveGroupRunRecord(
  host: KnowledgeHostClient | null | undefined,
  record: GroupRunLedgerRecord & { allowReplace?: boolean },
): Promise<boolean> {
  if (!host) return true;
  try {
    const res = await host.call<{ ok?: boolean; stale?: boolean }>("groupRuns.upsert", record);
    if (res && typeof res.ok === "boolean") return res.ok;
    return true;
  } catch (error) {
    if (!isUnsupportedRpc(error)) {
      console.warn("Group run ledger write failed:", error instanceof Error ? error.message : String(error));
    }
    return true;
  }
}

export async function loadGroupRunRecord(
  host: KnowledgeHostClient | null | undefined,
  sessionId: string,
): Promise<GroupRunLedgerRecord | null> {
  if (!host) return null;
  try {
    const res = await host.call<{ run?: unknown }>("groupRuns.get", { sessionId });
    return isLedgerRecord(res?.run) ? res.run : null;
  } catch (error) {
    if (!isUnsupportedRpc(error)) {
      console.warn("Group run ledger read failed:", error instanceof Error ? error.message : String(error));
    }
    return null;
  }
}

export async function listGroupRunRecords(
  host: KnowledgeHostClient | null | undefined,
): Promise<GroupRunLedgerRecord[]> {
  if (!host) return [];
  try {
    const res = await host.call<{ runs?: unknown }>("groupRuns.list", {});
    if (!Array.isArray(res?.runs)) return [];
    return res.runs.filter(isLedgerRecord);
  } catch (error) {
    if (!isUnsupportedRpc(error)) {
      console.warn("Group run ledger list failed:", error instanceof Error ? error.message : String(error));
    }
    return [];
  }
}

export async function clearGroupRunRecord(
  host: KnowledgeHostClient | null | undefined,
  sessionId: string,
): Promise<void> {
  if (!host) return;
  try {
    await host.call("groupRuns.delete", { sessionId });
  } catch (error) {
    if (!isUnsupportedRpc(error)) {
      console.warn("Group run ledger delete failed:", error instanceof Error ? error.message : String(error));
    }
  }
}

export function matchesGroupConfig(
  record: GroupRunLedgerRecord,
  config: GroupChatConfig,
  keyOf: (cfg: GroupChatConfig) => string,
): boolean {
  return record.configKey === keyOf(config);
}

/**
 * In-memory cache + SQLite write-through store for group run continuations and
 * waiting-user owners, isolating hydration and fencing persistence from the
 * orchestrator loop.
 */
export class GroupRunLedgerStore {
  readonly resumes = new Map<string, GroupResume>();
  readonly waiting = new Map<string, PersistedWaitingOwner>();
  readonly questions = new Map<string, GroupRunState>();
  private readonly toolQueue: GroupToolQueue;
  private hydrated = false;

  constructor(toolQueue: GroupToolQueue) {
    this.toolQueue = toolQueue;
  }

  private async adopt(host: KnowledgeHostClient, row: GroupRunLedgerRecord, isActive: (sessionId: string) => boolean) {
    if (isActive(row.sessionId) || this.resumes.has(row.sessionId) || this.waiting.has(row.sessionId)) return;
    if (row.status === "waiting" && row.state.notice === "awaitingUser" && row.state.pendingAsk) {
      // Protocol questions, unlike legacy supervisor waits, need no resume cursor.
      const { sessionId, state, runId } = row;
      const owner = row.state.pendingAsk.employeeId;
      try {
        const session = await loadGroupSession(host, sessionId);
        const tail = session.messages.at(-1);
        // Host transcripts retain message IDs, but not Electron's group turnId.
        // Older ledgers have no waiting owner: bind those to the original request and asker.
        const request = session.messages[latestRequestIndex(session.messages)];
        if (isActive(sessionId) || session.hasMoreAfter || state.running || state.sessionId !== sessionId ||
            state.runId !== runId || state.seq !== row.seq || tail?.role !== "assistant" ||
            (tail.turnId && tail.turnId !== runId) || (request && request.id !== row.requestId) ||
            row.configKey !== resumeConfigKey(normalizeGroupChatConfig(session.groupConfig))) return;
        if (row.waiting) {
          if (row.waiting.lastId !== tail.id || row.waiting.owner !== owner || row.waiting.configKey !== row.configKey) return;
        } else if (!request || tail.senderEmployeeId !== owner) return;
        this.questions.set(sessionId, state);
        this.waiting.set(sessionId, { owner, lastId: tail.id, configKey: row.configKey });
      } catch {
        // Do not resurrect a question without its transcript. A later reload can retry.
      }
      return;
    }
    if (row.waiting && row.status === "waiting") {
      const { sessionId } = row;
      this.waiting.set(sessionId, row.waiting);
      if (row.resume || !row.toolState || row.state.routeKind !== "handoff" || row.state.tasks?.length) return;
      try {
        const session = await loadGroupSession(host, sessionId);
        if (session.messages.at(-1)?.id !== row.waiting.lastId) return;
        const members = await loadGroupMembers(host, session.groupConfig!.memberIds);
        const offer = legacyWaitReview(row, session, members.map(m => m.profile), this.toolQueue);
        if (!offer || isActive(sessionId) || this.waiting.get(sessionId) !== row.waiting) return;
        this.waiting.delete(sessionId);
        this.resumes.set(sessionId, offer);
      } catch {
        // History or profiles may be unavailable during startup. Keep the original answer binding.
      }
      return;
    }
    if (row.resume && !this.resumes.has(row.sessionId)) {
      const restored = deserializeGroupResume(row.resume, row.toolState, this.toolQueue);
      if (restored) this.resumes.set(row.sessionId, { ...restored, state: row.state });
    }
  }

  async hydrateAll(host: KnowledgeHostClient | null | undefined, isActive: (sessionId: string) => boolean): Promise<void> {
    if (!host) return;
    const rows = await listGroupRunRecords(host);
    for (const row of rows) await this.adopt(host, row, isActive);
    this.hydrated = true;
  }

  async ensureSession(host: KnowledgeHostClient | null | undefined, sessionId: string, isActive: (id: string) => boolean): Promise<void> {
    if (!host || this.hydrated || this.resumes.has(sessionId) || this.waiting.has(sessionId)) return;
    const row = await loadGroupRunRecord(host, sessionId);
    if (row) await this.adopt(host, row, isActive);
  }

  async matchesWait(host: KnowledgeHostClient, session: SessionDetail, members: EmployeeProfile[], resume: GroupResume) {
    if (!resume.waitReviewKey) return true;
    const row = await loadGroupRunRecord(host, session.id);
    return !!row && this.resumes.get(session.id) === resume &&
      legacyWaitReview(row, session, members, this.toolQueue)?.waitReviewKey === resume.waitReviewKey;
  }

  persist(
    host: KnowledgeHostClient | null | undefined,
    run: {
      runId: string;
      seq: number;
      state: GroupRunState;
      tools: GroupToolRun;
      request?: { id: string; configKey: string };
    },
    allowReplace = false,
  ): void {
    const { sessionId } = run.state;
    const resume = this.resumes.get(sessionId);
    const waiting = this.waiting.get(sessionId);
    const serialized = serializeGroupResume(resume);
    const status = ledgerStatusForRun(run.state, Boolean(resume), Boolean(waiting));
    if (status === "waiting" && run.state.pendingAsk && run.state.notice === "awaitingUser") {
      this.questions.set(sessionId, run.state);
    } else {
      this.questions.delete(sessionId);
    }
    void saveGroupRunRecord(host, {
      sessionId, runId: run.runId, seq: run.seq, status,
      requestId: run.request?.id ?? null, configKey: run.request?.configKey ?? "",
      state: run.state, resume: serialized.resume ?? null, waiting: waiting ?? null,
      toolState: serialized.toolState ?? run.tools.snapshot(), allowReplace,
    });
  }

  clear(host: KnowledgeHostClient | null | undefined, sessionId: string): void {
    this.questions.delete(sessionId);
    void clearGroupRunRecord(host, sessionId);
  }
}
