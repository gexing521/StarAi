import { createHash, randomUUID } from "node:crypto";
import type { Context, Message as PiMessage } from "@earendil-works/pi-ai";
import type { RuntimeProviderConfig } from "@pi-desktop/agent-runtime";
import {
  DEFAULT_GROUP_MAX_TURNS,
  MAX_GROUP_PARALLEL_SPEAKERS,
  clampGroupMaxRounds,
  employeeCanMutate,
  employeeProfileFromSubagentRecord,
  extractEmployeeMemoryDirectives,
  normalizeGroupChatConfig,
  projectGroupHistoryForEmployee,
  type AgentEventEnvelope,
  type EmployeeProfile,
  type GroupChatConfig,
  type GroupRouteMeta,
  type GroupRunState,
  type GroupSenderSnapshot,
  type SessionDetail,
  type ThinkingLevel,
  type UiMessage,
  type UserSubagentRecord,
} from "@pi-desktop/shared";
import {
  buildEmployeeSystemContext,
  parseEmployeeModelPin,
} from "./employee-prompt-helper.ts";
import {
  applyEmployeeMemoryIteration,
  type KnowledgeHostClient,
} from "./employee-knowledge-service.ts";
import {
  parseRouterJsonResponse,
  planGroupRound,
  type LightweightRouterFn,
} from "./group-router.ts";
import { buildSupervisorPrompt, groupParticipationHistory } from "./group-discussion.ts";
import { GroupWriteLock } from "./group-write-lock.ts";

export type GroupCompletionFn = (
  provider: RuntimeProviderConfig,
  context: Context,
  thinkingLevel: ThinkingLevel,
  options?: {
    signal?: AbortSignal;
    maxOutputTokens?: number;
    sessionId?: string;
  },
) => Promise<{ text: string; usage?: UiMessage["usage"] }>;

export type ResolvedGroupLaunch = {
  provider: RuntimeProviderConfig;
  providerId: string;
  modelId: string;
  thinkingLevel: ThinkingLevel;
};

export type GroupOrchestratorDeps = {
  getHost: () => KnowledgeHostClient | null;
  emitAgentEvent: (envelope: AgentEventEnvelope) => void;
  emitGroupState: (state: GroupRunState) => void;
  emitSessionsChanged?: (payload: { sessionId: string; reason: string }) => void;
  resolveEmployeeLaunch: (params: {
    sessionId: string;
    session: SessionDetail;
    employee?: EmployeeProfile;
    overridePin?: { providerId: string; modelId: string } | null;
    overrideThinking?: ThinkingLevel;
  }) => Promise<ResolvedGroupLaunch>;
  completeTurn: GroupCompletionFn;
  memoryBaseDir?: string;
  /** Optional override for transient retry backoff delays in ms (for deterministic tests). */
  retryDelaysMs?: readonly number[];
};

type LoadedEmployee = {
  profile: EmployeeProfile;
  body: string;
};

type ActiveGroupRun = {
  runId: string;
  controller: AbortController;
  state: GroupRunState;
};

function makeSenderSnapshot(
  employee: EmployeeProfile,
  launch?: Pick<ResolvedGroupLaunch, "providerId" | "modelId">,
): GroupSenderSnapshot {
  return {
    employeeId: employee.id,
    displayName: employee.displayName,
    role: employee.role,
    avatarTone: employee.avatarTone,
    avatarGlyph: employee.avatarGlyph,
    ...(employee.avatarImage ? { avatarImage: employee.avatarImage } : {}),
    modelId: launch?.modelId,
    providerId: launch?.providerId,
  };
}

/**
 * Derive a deterministic RFC-4122 UUID per (sessionId, scope) so each employee
 * and the lightweight router get their own isolated upstream session affinity /
 * prompt-cache slot instead of colliding different system prompts under one key.
 */
export function groupAffinitySessionId(sessionId: string, scope: string): string {
  const bytes = createHash("sha256").update(`${sessionId}\0${scope}`).digest();
  // Stamp RFC-4122 version 4 and variant 1 bits so strict UUID validators accept it.
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

const NON_RETRIABLE_GROUP_ERROR_CODES = new Set([
  "TURN_ABORTED",
  "PROVIDER_UNAUTHORIZED",
  "CONTEXT_TOO_LARGE",
  "MODEL_REFUSAL",
  "MODEL_NOT_CONFIGURED",
  "STARAI_LOGIN_REQUIRED",
  "STARAI_SESSION_REFUSAL",
]);

const RETRIABLE_GROUP_ERROR_CODES = new Set([
  "PROVIDER_ERROR",
  "STREAM_FAILED",
  "NETWORK_ERROR",
  "TIMEOUT",
  "PROVIDER_RATE_LIMITED",
  "STARAI_AUTH_BUSY",
  "EMPTY_COMPLETION",
]);

const TRANSIENT_GROUP_ERROR_PATTERN =
  /站点出错了|请稍后重试|temporarily|rate.?limit|overloaded|502|503|504|bad gateway|service unavailable|socket hang up|econnreset|etimedout|terminated/i;

export function isRetriableGroupTurnError(error: unknown): boolean {
  if (isAbortError(error)) return false;
  if (!error || typeof error !== "object") {
    return TRANSIENT_GROUP_ERROR_PATTERN.test(String(error ?? ""));
  }
  const err = error as {
    errorCode?: unknown;
    code?: unknown;
    message?: unknown;
    data?: { retriable?: unknown; errorCode?: unknown };
  };
  const code = String(err.errorCode ?? err.data?.errorCode ?? err.code ?? "");
  if (NON_RETRIABLE_GROUP_ERROR_CODES.has(code)) return false;
  if (err.data?.retriable === true) return true;
  if (RETRIABLE_GROUP_ERROR_CODES.has(code)) {
    // Respect explicit retriable === false only when message doesn't report a transient relay hiccup.
    if (err.data?.retriable === false && !TRANSIENT_GROUP_ERROR_PATTERN.test(String(err.message ?? ""))) {
      return false;
    }
    return true;
  }
  return TRANSIENT_GROUP_ERROR_PATTERN.test(String(err.message ?? ""));
}

const DEFAULT_EMPLOYEE_RETRY_DELAYS_MS = [800, 1800] as const;

async function delayWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return;
  await new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function toPiContext(
  systemPrompt: string,
  projectedHistory: ReadonlyArray<{ role: "user" | "assistant"; content: string }>,
  target?: { providerId?: string; modelId?: string },
): Context {
  const now = Date.now();
  const messages: PiMessage[] = projectedHistory.map((item, idx) =>
    item.role === "user"
      ? {
          role: "user",
          content: item.content,
          timestamp: now - (projectedHistory.length - idx) * 10,
        }
      : {
          role: "assistant",
          content: [{ type: "text", text: item.content }],
          api: "openai-completions",
          provider: target?.providerId || "starai",
          model: target?.modelId || "group-history",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: now - (projectedHistory.length - idx) * 10,
        },
  );
  return { systemPrompt, messages };
}

function formatRecentTranscriptForRouter(messages: readonly UiMessage[]): string {
  return messages
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim()
      && (!m.status || m.status === "complete"))
    .slice(-8)
    .map((m) => {
      if (m.role === "user") return `[用户]: ${m.content.slice(0, 260)}`;
      const name = m.senderSnapshot?.displayName || m.senderEmployeeId || "助手";
      return `[${name}]: ${m.content.slice(0, 260)}`;
    })
    .join("\n");
}

function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { name?: string; errorCode?: string; code?: string };
  return e.name === "AbortError" || e.errorCode === "TURN_ABORTED" || e.code === "TURN_ABORTED";
}

export class GroupOrchestrator {
  private readonly deps: GroupOrchestratorDeps;
  private readonly activeRuns = new Map<string, ActiveGroupRun>();
  private readonly writeLock = new GroupWriteLock();

  constructor(deps: GroupOrchestratorDeps) {
    this.deps = deps;
  }

  isRunning(sessionId: string): boolean {
    return this.activeRuns.has(sessionId);
  }

  stop(sessionId: string): boolean {
    const active = this.activeRuns.get(sessionId);
    if (!active) return false;
    active.controller.abort();
    active.state = {
      ...active.state,
      running: false,
      notice: "stopped",
      activeSpeakerIds: [],
      queuedSpeakerIds: [],
      writeLockOwnerId: undefined,
    };
    this.deps.emitGroupState(active.state);
    return true;
  }

  async send(input: {
    sessionId: string;
    text: string;
    mentionedEmployeeIds?: string[];
    truncateFromMessageId?: string;
  }): Promise<{ ok: true; runId: string; userMessageId: string }> {
    const sessionId = String(input.sessionId ?? "").trim();
    const text = String(input.text ?? "").trim();
    if (!sessionId || !text) {
      throw new Error("sessionId and message text are required");
    }

    const host = this.deps.getHost();
    if (!host) {
      throw new Error("Host process is unavailable");
    }

    // Instant user interjection: abort any currently running group turn first.
    if (this.activeRuns.has(sessionId)) {
      this.stop(sessionId);
    }

    let revisionMeta:
      | { rootUserId: string; revisionCount: number; activeRevision: number }
      | undefined;
    const truncateFromMessageId = input.truncateFromMessageId?.trim();
    if (truncateFromMessageId) {
      const truncated = await host.call<{
        revision?: {
          rootUserId?: string;
          revisionCount?: number;
          activeRevision?: number;
        } | null;
      }>("session.truncateFrom", {
        sessionId,
        fromMessageId: truncateFromMessageId,
      });
      const rev = truncated?.revision;
      if (
        rev?.rootUserId &&
        typeof rev.revisionCount === "number" &&
        typeof rev.activeRevision === "number"
      ) {
        revisionMeta = {
          rootUserId: rev.rootUserId,
          revisionCount: rev.revisionCount,
          activeRevision: rev.activeRevision,
        };
      }
    }

    const detailRes = await host.call<{ session?: SessionDetail | null }>("session.get", {
      id: sessionId,
      messageLimit: 60,
    });
    const session = detailRes?.session;
    if (!session) {
      throw new Error(`Group session not found: ${sessionId}`);
    }
    if (session.sessionKind !== "group" || !session.groupConfig) {
      throw new Error("Target session is not a group chat");
    }

    const config = normalizeGroupChatConfig(session.groupConfig);
    const maxRounds = clampGroupMaxRounds(config.maxRounds);

    // Load member profiles and SOUL bodies from host-core.
    const loadedMembers = await this.loadMembers(host, config.memberIds);
    if (loadedMembers.length === 0) {
      throw new Error("No valid AI employees found in this group");
    }

    const runId = `group-run:${randomUUID()}`;
    const userMessageId = `msg-user:${randomUUID()}`;
    const userMessage: UiMessage = {
      id: userMessageId,
      role: "user",
      content: text,
      createdAt: new Date().toISOString(),
      status: "complete",
      ...(revisionMeta
        ? {
            revisionRootId: revisionMeta.rootUserId,
            revisionCount: revisionMeta.revisionCount,
            activeRevision: revisionMeta.activeRevision,
          }
        : {}),
    };

    await host.call("session.appendMessage", { sessionId, message: userMessage });

    const history: UiMessage[] = [...(session.messages ?? []), userMessage];
    const controller = new AbortController();
    const initialState: GroupRunState = {
      sessionId,
      running: true,
      activeSpeakerIds: [],
      queuedSpeakerIds: [],
      completedSpeakerIds: [],
      failedSpeakerIds: [],
      turnsStarted: 0,
      maxTurns: config.maxTurns ?? DEFAULT_GROUP_MAX_TURNS,
      round: 1,
      maxRounds,
    };
    const activeRun: ActiveGroupRun = { runId, controller, state: initialState };
    this.activeRuns.set(sessionId, activeRun);

    this.emit(sessionId, runId, { type: "message_start", message: userMessage });
    this.emit(sessionId, runId, { type: "message_end", message: userMessage });
    this.emit(sessionId, runId, { type: "agent_start" });
    this.deps.emitGroupState(initialState);

    // Execute orchestration asynchronously so IPC invoke resolves immediately with runId,
    // while streaming events flow to the renderer cleanly.
    void this.runLoop({
      host,
      sessionId,
      session,
      config,
      maxRounds,
      loadedMembers,
      history,
      userText: text,
      mentionedEmployeeIds: input.mentionedEmployeeIds ?? [],
      activeRun,
    });

    return { ok: true, runId, userMessageId };
  }

  /** Await completion of an active group run (useful for deterministic tests). */
  async sendAndWait(input: {
    sessionId: string;
    text: string;
    mentionedEmployeeIds?: string[];
    truncateFromMessageId?: string;
  }): Promise<{ ok: true; runId: string; userMessageId: string }> {
    const res = await this.send(input);
    const started = Date.now();
    while (this.activeRuns.get(input.sessionId)?.runId === res.runId) {
      if (Date.now() - started > 30_000) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    return res;
  }

  private async loadMembers(
    host: KnowledgeHostClient,
    memberIds: readonly string[],
  ): Promise<LoadedEmployee[]> {
    const out: LoadedEmployee[] = [];
    for (const id of memberIds) {
      try {
        const res = await host.call<{ subagent?: UserSubagentRecord | null; body?: string }>(
          "agents.read",
          { id },
        );
        if (!res?.subagent) continue;
        out.push({
          profile: employeeProfileFromSubagentRecord(res.subagent),
          body: res.body ?? "",
        });
      } catch {
        // Skip deleted/missing member gracefully.
      }
    }
    return out;
  }

  private emit(sessionId: string, turnId: string, event: AgentEventEnvelope["event"]): void {
    this.deps.emitAgentEvent({
      sessionId,
      turnId,
      ts: Date.now(),
      event,
    });
  }

  private updateRunState(activeRun: ActiveGroupRun, patch: Partial<GroupRunState>): void {
    if (activeRun.controller.signal.aborted || this.activeRuns.get(activeRun.state.sessionId) !== activeRun) return;
    activeRun.state = { ...activeRun.state, ...patch };
    this.deps.emitGroupState(activeRun.state);
  }

  private async runLoop(params: {
    host: KnowledgeHostClient;
    sessionId: string;
    session: SessionDetail;
    config: GroupChatConfig;
    maxRounds: number;
    loadedMembers: readonly LoadedEmployee[];
    history: UiMessage[];
    userText: string;
    mentionedEmployeeIds: readonly string[];
    activeRun: ActiveGroupRun;
  }): Promise<void> {
    const {
      host,
      sessionId,
      session,
      config,
      maxRounds,
      loadedMembers,
      history,
      userText,
      mentionedEmployeeIds,
      activeRun,
    } = params;
    const { signal } = activeRun.controller;
    const membersById = new Map(loadedMembers.map((m) => [m.profile.id, m]));
    const profiles = loadedMembers.map((m) => m.profile);
    const peerRoster = profiles
      .map((m) => `${m.displayName}（${m.role || m.category}，id=${m.id}）`)
      .join("、");
    const alreadySpokenIds: string[] = [];
    const producedMessageIds: string[] = [];
    const maxTurns = config.maxTurns ?? DEFAULT_GROUP_MAX_TURNS;
    const participation = groupParticipationHistory(session.messages ?? []);

    const llmRouter: LightweightRouterFn = async (routerInput) => {
      if (signal.aborted) return null;
      const launch = await this.deps.resolveEmployeeLaunch({ sessionId, session });
      if (signal.aborted) return null;
      const routerPrompt = buildSupervisorPrompt(routerInput);
      const res = await this.deps.completeTurn(
        launch.provider,
        toPiContext(
          routerPrompt,
          [
            {
              role: "user",
              content: `最近对话：\n${routerInput.recentTranscript}\n\n最新用户消息：${routerInput.userText}`,
            },
          ],
          launch,
        ),
        "off",
        {
          signal,
          maxOutputTokens: 220,
          sessionId: groupAffinitySessionId(sessionId, "__router__"),
        },
      );
      return parseRouterJsonResponse(res.text);
    };

    try {
      for (let round = 1; round <= maxRounds; round += 1) {
        if (signal.aborted) break;
        const remainingTurns = maxTurns - (activeRun.state.turnsStarted ?? 0);
        if (remainingTurns <= 0) break;

        const plan = await planGroupRound({
          config,
          members: profiles,
          userText,
          mentionedEmployeeIds,
          recentTranscript: formatRecentTranscriptForRouter(history),
          round,
          maxRounds,
          alreadySpokenIds,
          participation,
          remainingTurns,
          llmRouter: config.mode === "discuss" ? llmRouter : undefined,
        });

        if (signal.aborted) break;
        if (!plan.speakers.length) {
          if (plan.notice) this.updateRunState(activeRun, { notice: plan.notice });
          break;
        }
        const admitted = plan.speakers.slice(0, remainingTurns);
        const limited = admitted.length < plan.speakers.length ||
          (admitted.length === remainingTurns && !plan.doneAfterRound && round < maxRounds);
        this.updateRunState(activeRun, {
          round,
          routingReason: plan.reason,
          queuedSpeakerIds: admitted.map((s) => s.id),
          notice: limited ? "turnLimit" : plan.notice,
        });

        const readonlySpeakers = admitted.filter((s) => !employeeCanMutate(s));
        const mutatingSpeakers = admitted.filter((s) => employeeCanMutate(s));

        const runOne = async (emp: EmployeeProfile): Promise<UiMessage | null> => {
          if (signal.aborted) return null;
          const loaded = membersById.get(emp.id);
          if (!loaded) return null;
          const routeMeta: GroupRouteMeta = {
            kind: plan.routeKind,
            round,
            maxRounds,
            reason: plan.reason,
          };

          const lockKey = session.projectPath || sessionId;
          let release: (() => void) | undefined;
          try {
            if (employeeCanMutate(emp)) {
              release = await this.writeLock.acquire(lockKey, emp.id, signal);
              this.updateRunState(activeRun, { writeLockOwnerId: emp.id });
            }
            if (signal.aborted) return null;
            const msg = await this.executeEmployeeTurn({
              host, sessionId, session, config, loaded, historySnapshot: [...history],
              peerRoster, queryHint: userText, routeMeta, round, maxRounds,
              instruction: plan.instruction, activeRun, signal,
            });
            if (msg) {
              const completed = new Set(activeRun.state.completedSpeakerIds);
              const failed = new Set(activeRun.state.failedSpeakerIds);
              completed.delete(emp.id);
              failed.delete(emp.id);
              (msg.status === "error" ? failed : completed).add(emp.id);
              this.updateRunState(activeRun, { completedSpeakerIds: [...completed], failedSpeakerIds: [...failed] });
            }
            return msg;
          } catch (error) {
            if (signal.aborted && isAbortError(error)) return null;
            throw error;
          } finally {
            if (release) {
              release();
              this.updateRunState(activeRun, { writeLockOwnerId: this.writeLock.ownerOf(lockKey) });
            }
          }
        };

        // Keep one history snapshot for the entire round, including later batches.
        const roundResults: Array<UiMessage | null> = [];
        const width = plan.parallel ? MAX_GROUP_PARALLEL_SPEAKERS : 1;
        for (let i = 0; i < readonlySpeakers.length && !signal.aborted; i += width) {
          const batch = readonlySpeakers.slice(i, i + width);
          roundResults.push(...await Promise.all(batch.map(runOne)));
        }
        for (const emp of mutatingSpeakers) {
          if (signal.aborted) break;
          roundResults.push(await runOne(emp));
        }

        for (const msg of roundResults) {
          if (msg) {
            history.push(msg);
            producedMessageIds.push(msg.id);
            if (msg.status === "complete" && msg.senderEmployeeId) alreadySpokenIds.push(msg.senderEmployeeId);
          }
        }

        if (plan.doneAfterRound || signal.aborted || limited) break;
        if (config.mode === "discuss" && !roundResults.some((msg) => msg?.status === "complete")) break;
      }
    } finally {
      if (this.activeRuns.get(sessionId)?.runId === activeRun.runId) {
        this.activeRuns.delete(sessionId);
        this.deps.emitGroupState({
          ...activeRun.state,
          running: false,
          activeSpeakerIds: [],
          queuedSpeakerIds: [],
          writeLockOwnerId: undefined,
        });
        this.emit(sessionId, activeRun.runId, { type: "agent_end", messageIds: producedMessageIds });
        this.deps.emitSessionsChanged?.({ sessionId, reason: "group-turn-complete" });
      }
    }
  }

  private async executeEmployeeTurn(params: {
    host: KnowledgeHostClient;
    sessionId: string;
    session: SessionDetail;
    config: GroupChatConfig;
    loaded: LoadedEmployee;
    historySnapshot: readonly UiMessage[];
    peerRoster: string;
    queryHint: string;
    routeMeta: GroupRouteMeta;
    round: number;
    maxRounds: number;
    instruction?: string;
    activeRun: ActiveGroupRun;
    signal: AbortSignal;
  }): Promise<UiMessage | null> {
    const {
      host,
      sessionId,
      session,
      config,
      loaded,
      historySnapshot,
      peerRoster,
      queryHint,
      routeMeta,
      round,
      maxRounds,
      instruction,
      activeRun,
      signal,
    } = params;
    const { profile, body } = loaded;
    const messageId = `msg-emp:${profile.id}:${randomUUID()}`;

    const addActiveSpeaker = () => {
      const nextActive = Array.from(new Set([...activeRun.state.activeSpeakerIds, profile.id]));
      const nextQueued = activeRun.state.queuedSpeakerIds.filter((id) => id !== profile.id);
      this.updateRunState(activeRun, {
        activeSpeakerIds: nextActive,
        queuedSpeakerIds: nextQueued,
        turnsStarted: (activeRun.state.turnsStarted ?? 0) + 1,
      });
    };
    const removeActiveSpeaker = () => {
      this.updateRunState(activeRun, {
        activeSpeakerIds: activeRun.state.activeSpeakerIds.filter((id) => id !== profile.id),
      });
    };

    addActiveSpeaker();

    let resolvedLaunch: ResolvedGroupLaunch | undefined;
    let builtCitations = routeMeta.citations;

    try {
      const pinned = parseEmployeeModelPin(profile.model);
      try {
        resolvedLaunch = await this.deps.resolveEmployeeLaunch({
          sessionId,
          session,
          employee: profile,
          overridePin: pinned,
          overrideThinking:
            profile.thinkingLevel && profile.thinkingLevel !== "omit"
              ? (profile.thinkingLevel as ThinkingLevel)
              : undefined,
        });
      } catch {
        // Fallback cleanly to session/default StarAI provider if employee's pinned model isn't configured.
        resolvedLaunch = await this.deps.resolveEmployeeLaunch({
          sessionId,
          session,
          employee: profile,
        });
      }

      const senderSnapshot = makeSenderSnapshot(profile, resolvedLaunch);
      const ctx = await buildEmployeeSystemContext({
        employee: profile,
        body,
        sharedKnowledgePaths: config.sharedKnowledgePaths,
        queryHint,
        groupContext: {
          groupTitle: session.title,
          topic: config.topic,
          mode: config.mode,
          peerRoster,
          round,
          maxRounds,
          instruction,
        },
        host,
        memoryBaseDir: this.deps.memoryBaseDir,
      });

      signal.throwIfAborted();
      builtCitations = ctx.citations.length > 0 ? ctx.citations : undefined;
      const finalRouteMeta: GroupRouteMeta = {
        ...routeMeta,
        ...(builtCitations ? { citations: builtCitations } : {}),
      };

      const streamingMsg: UiMessage = {
        id: messageId,
        turnId: activeRun.runId,
        role: "assistant",
        content: "",
        createdAt: new Date().toISOString(),
        status: "streaming",
        senderEmployeeId: profile.id,
        senderSnapshot,
        routeMeta: finalRouteMeta,
      };
      this.emit(sessionId, activeRun.runId, { type: "message_start", message: streamingMsg });

      const projected = projectGroupHistoryForEmployee(historySnapshot, profile.id);
      const piContext = toPiContext(ctx.systemPrompt, projected, resolvedLaunch);
      const affinitySessionId = groupAffinitySessionId(sessionId, profile.id);
      const retryDelays = this.deps.retryDelaysMs ?? DEFAULT_EMPLOYEE_RETRY_DELAYS_MS;
      let completion!: { text: string; usage?: UiMessage["usage"] };
      for (let attempt = 0; ; attempt += 1) {
        try {
          completion = await this.deps.completeTurn(
            resolvedLaunch.provider,
            piContext,
            resolvedLaunch.thinkingLevel,
            { signal, sessionId: affinitySessionId },
          );
          break;
        } catch (err) {
          const delayMs = retryDelays[attempt];
          if (
            delayMs === undefined ||
            signal.aborted ||
            !isRetriableGroupTurnError(err)
          ) {
            throw err;
          }
          await delayWithAbort(delayMs, signal);
          if (signal.aborted) throw err;
        }
      }

      signal.throwIfAborted();
      let finalContent = completion.text;
      if (profile.memoryEnabled && typeof finalContent === "string") {
        const extracted = extractEmployeeMemoryDirectives(finalContent);
        if (extracted.hasDirectives) {
          finalContent = extracted.cleanedText;
          try {
            applyEmployeeMemoryIteration(
              profile.id,
              extracted,
              this.deps.memoryBaseDir,
            );
          } catch {
            // Non-fatal: never drop an employee reply if memory write fails.
          }
        }
      }

      const finalMsg: UiMessage = {
        ...streamingMsg,
        content: finalContent,
        status: "complete",
        ...(completion.usage ? { usage: completion.usage } : {}),
      };
      await host.call("session.appendMessage", { sessionId, message: finalMsg });
      this.emit(sessionId, activeRun.runId, { type: "message_end", message: finalMsg });
      return finalMsg;
    } catch (error) {
      const senderSnapshot = makeSenderSnapshot(profile, resolvedLaunch);
      const finalRouteMeta: GroupRouteMeta = {
        ...routeMeta,
        ...(builtCitations ? { citations: builtCitations } : {}),
      };

      if (isAbortError(error) || signal.aborted) {
        const abortedMsg: UiMessage = {
          id: messageId,
          turnId: activeRun.runId,
          role: "assistant",
          content: "",
          createdAt: new Date().toISOString(),
          status: "aborted",
          senderEmployeeId: profile.id,
          senderSnapshot,
          routeMeta: finalRouteMeta,
        };
        this.emit(sessionId, activeRun.runId, { type: "message_end", message: abortedMsg });
        return null;
      }

      // Isolated error card: sibling employees stay completely unaffected!
      const errText = error instanceof Error ? error.message : String(error);
      const errorMsg: UiMessage = {
        id: messageId,
        turnId: activeRun.runId,
        role: "assistant",
        content: `⚠️ ${profile.displayName} 暂时无法完成回复：${errText}`,
        createdAt: new Date().toISOString(),
        status: "error",
        senderEmployeeId: profile.id,
        senderSnapshot,
        routeMeta: finalRouteMeta,
      };
      await host.call("session.appendMessage", { sessionId, message: errorMsg }).catch(() => {});
      this.emit(sessionId, activeRun.runId, { type: "message_end", message: errorMsg });
      return errorMsg;
    } finally {
      removeActiveSpeaker();
    }
  }
}
