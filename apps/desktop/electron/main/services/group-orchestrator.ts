import { randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/pi-ai";
import { GroupToolQueue, GroupToolRun, type GroupToolDeps } from "./group-tools.ts";
import type { RuntimeProviderConfig } from "@pi-desktop/agent-runtime";
import {
  DEFAULT_GROUP_MAX_TURNS,
  MAX_GROUP_PARALLEL_SPEAKERS,
  clampGroupMaxRounds,
  employeeProfileFromSubagentRecord,
  normalizeGroupChatConfig,
  type AgentPromptAttachment,
  type AgentEventEnvelope,
  type EmployeeProfile,
  type GroupChatConfig,
  type GroupRouteKind,
  type GroupRouteMeta,
  type GroupRunState,
  type SessionDetail,
  type ThinkingLevel,
  type UiMessage,
  type UserSubagentRecord,
} from "@pi-desktop/shared";
import { composerReferenceProject } from "../composer-file-references.ts";
import { preparePromptAttachments, type PreparedPromptAttachment } from "../prompt-attachments.ts";
import { resolveSessionReferences } from "../session-references.ts";
import { prepareGroupInput, replayStoredAttachments, type GroupInput } from "./group-input.ts";
import { formatRecentTranscriptForRouter, groupRoutingText } from "./group-prompt.ts";
import { routerContext } from "./group-context.ts";
import { groupReferences, type GroupReferences } from "./group-memory.ts";
import type { KnowledgeHostClient } from "./employee-knowledge-service.ts";
import {
  employeeHandoff,
  parseRouterJsonResponse,
  planGroupRound,
  type LightweightRouterFn,
} from "./group-router.ts";
import { buildSupervisorPrompt, groupParticipationHistory } from "./group-discussion.ts";
import { planCoordination, type GroupCoordination } from "./group-coordination.ts";
import { isAbortError, isRetriableGroupTurnError } from "./group-errors.ts";
import {
  groupAffinitySessionId, runEmployeeTurn, type EmployeeTurnParams, type LoadedEmployee,
} from "./group-employee-turn.ts";

export { groupAffinitySessionId, isRetriableGroupTurnError };

export type GroupCompletionFn = (
  provider: RuntimeProviderConfig,
  context: Context,
  thinkingLevel: ThinkingLevel,
  options?: {
    signal?: AbortSignal;
    maxOutputTokens?: number;
    sessionId?: string;
    onText?: (text: string) => void;
  },
) => Promise<{ text: string; usage?: UiMessage["usage"] }>;

export type ResolvedGroupLaunch = {
  provider: RuntimeProviderConfig;
  providerId: string;
  modelId: string;
  thinkingLevel: ThinkingLevel;
  commandShell?: Pick<import("@pi-desktop/shared").CommandShellOption, "id" | "dialect">;
};

export type GroupOrchestratorDeps = GroupToolDeps & {
  dataDir: string;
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

type GroupSendInput = {
  sessionId: string;
  text: string;
  attachments?: AgentPromptAttachment[];
  mentionedEmployeeIds?: string[];
  truncateFromMessageId?: string;
};

type ActiveGroupRun = {
  runId: string;
  controller: AbortController;
  state: GroupRunState;
  tools: GroupToolRun;
  /** Resolves once every speaker of this run has settled its persistence. */
  settled?: Promise<void>;
  /** Keep a stopped speaker's partial text, unless a revision replaces the turn. */
  keepPartial: boolean;
};

/** Why a run stops: an explicit Stop, an interjection, or a revision that truncates it. */
type GroupStopReason = "stop" | "send" | "truncate";

const RUN_SETTLE_TIMEOUT_MS = 2000;

function invalidArgument(message: string): Error {
  return Object.assign(new Error(message), { errorCode: "INVALID_ARGUMENT" });
}

/** One roster line shared by every member prompt of a run. */
function rosterLine(profiles: readonly EmployeeProfile[]): string {
  return profiles.map((m) => `${m.displayName}（${m.role || m.category}，id=${m.id}）`).join("、");
}

/** A regenerated reply keeps its route but not the original, unstored moderator note. */
function regenerateInstruction(kind: GroupRouteKind): string {
  return kind === "summary"
    ? "Summarize consensus, differences and next steps. Do not introduce new topics."
    : "Write a fresh version of your reply to the latest request. Do not mention that it was rewritten.";
}

/** Wait for a stopping run to persist, at most `ms`. The timer never outlives the wait. */
async function settleWithin(settled: Promise<void> | undefined, ms: number, signal?: AbortSignal): Promise<void> {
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
async function loadGroupSession(host: KnowledgeHostClient, sessionId: string, around?: string) {
  const { session } = await host.call<{ session?: SessionDetail | null }>("session.get", {
    id: sessionId, messageLimit: 60, contentLimit: 64 * 1024, ...(around ? { messageAround: around } : {}),
  });
  if (!session) throw new Error(`Group session not found: ${sessionId}`);
  if (session.sessionKind !== "group" || !session.groupConfig) throw new Error("Target session is not a group chat");
  return session;
}

export class GroupOrchestrator {
  private readonly deps: GroupOrchestratorDeps;
  private readonly activeRuns = new Map<string, ActiveGroupRun>();
  private readonly preparing = new Map<string, AbortController>();
  /** The latest send's preparation, so sends to one session commit in order. */
  private readonly preparations = new Map<string, Promise<unknown>>();
  private readonly toolQueue = new GroupToolQueue();

  constructor(deps: GroupOrchestratorDeps) {
    this.deps = deps;
  }

  stopAll() {
    for (const id of new Set([...this.preparing.keys(), ...this.activeRuns.keys()])) this.stop(id);
  }

  isRunning(sessionId: string): boolean {
    return this.preparing.has(sessionId) || this.activeRuns.has(sessionId);
  }

  stop(sessionId: string, reason: GroupStopReason = "stop"): boolean {
    const preparing = this.preparing.get(sessionId);
    preparing?.abort();
    const active = this.activeRuns.get(sessionId);
    if (!active) return !!preparing;
    active.keepPartial &&= reason !== "truncate";
    active.controller.abort();
    // Only an explicit Stop says "Discussion stopped"; an interjection or a
    // revision is followed by its own run straight away.
    const next: GroupRunState = { ...active.state, running: false, activeSpeakerIds: [], queuedSpeakerIds: [] };
    delete next.notice;
    if (reason === "stop") next.notice = "stopped";
    active.state = next;
    this.deps.emitGroupState(active.state);
    return true;
  }

  async send(input: GroupSendInput): Promise<{ ok: true; runId: string; userMessageId: string }> {
    const sessionId = String(input.sessionId ?? "").trim();
    const text = String(input.text ?? "").trim();
    if (!sessionId || (!text && !input.attachments?.length)) {
      throw new Error("A sessionId and message text or attachments are required");
    }

    const host = this.deps.getHost();
    if (!host) {
      throw new Error("Host process is unavailable");
    }

    // A Stop or interjection can arrive during session/attachment preparation.
    const earlier = this.preparations.get(sessionId);
    this.stop(sessionId, input.truncateFromMessageId?.trim() ? "truncate" : "send");
    const controller = new AbortController();
    this.preparing.set(sessionId, controller);
    const preparation = (async () => {
      // An earlier send that already committed its prompt registers its run
      // (already stopped) before this one continues, so prompts never interleave.
      await earlier?.catch(() => undefined);
      // Let the interrupted speakers persist their partial replies first, so a
      // new prompt or a truncation never lands before a reply it supersedes.
      await settleWithin(this.activeRuns.get(sessionId)?.settled, RUN_SETTLE_TIMEOUT_MS, controller.signal);
      controller.signal.throwIfAborted();
      return this.start(input, sessionId, text, host, controller);
    })();
    this.preparations.set(sessionId, preparation);
    try {
      return await preparation;
    } finally {
      if (this.preparing.get(sessionId) === controller) this.preparing.delete(sessionId);
      if (this.preparations.get(sessionId) === preparation) this.preparations.delete(sessionId);
    }
  }

  private async start(input: GroupSendInput, sessionId: string, text: string, host: KnowledgeHostClient, controller: AbortController) {
    let session = await loadGroupSession(host, sessionId);
    controller.signal.throwIfAborted();
    // Validate and snapshot the sources before truncating any previous revision.
    const prepared = await preparePromptAttachments(
      this.deps.dataDir, sessionId, composerReferenceProject(session), input.attachments ?? [], "mixed", text,
    );
    controller.signal.throwIfAborted();

    let revisionMeta:
      | { rootUserId: string; revisionCount: number; activeRevision: number }
      | undefined;
    const truncateFromMessageId = input.truncateFromMessageId?.trim();
    // Truncating (or appending the prompt) commits this send. After that a
    // Stop still runs to completion here and ends the run normally, so the
    // revised transcript never loses its new prompt.
    if (truncateFromMessageId) {
      controller.signal.throwIfAborted();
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
      session = await loadGroupSession(host, sessionId);
    }

    const config = normalizeGroupChatConfig(session.groupConfig);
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
      ...(prepared.length ? { attachments: prepared.map((item) => item.message) } : {}),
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

    const userText = groupRoutingText(userMessage);
    const mentionedEmployeeIds = input.mentionedEmployeeIds ?? [];
    const coordination = planCoordination({ config, members: loadedMembers.map(m => m.profile), userText, mentionedEmployeeIds });
    const maxRounds = coordination?.rounds.length ?? (config.mode === "handoff"
      ? Math.max(1, config.memberIds.filter(id => !config.mutedIds?.includes(id)).length)
      : clampGroupMaxRounds(config.maxRounds));
    const references = await resolveSessionReferences({ host, sessionId, projectPath: session.projectPath, content: userText });
    if (references.length) userMessage.attachments = [...(userMessage.attachments ?? []), ...references];
    if (!truncateFromMessageId) controller.signal.throwIfAborted();
    await host.call("session.appendMessage", { sessionId, message: userMessage });

    const history: UiMessage[] = [...(session.messages ?? []), userMessage];
    const initialState: GroupRunState = {
      sessionId,
      running: true,
      activeSpeakerIds: [],
      queuedSpeakerIds: [],
      completedSpeakerIds: [],
      failedSpeakerIds: [],
      turnsStarted: 0,
      maxTurns: config.maxTurns ?? DEFAULT_GROUP_MAX_TURNS,
      ...(config.maxRunTokens ? { tokensUsed: 0, maxRunTokens: config.maxRunTokens } : {}),
      round: 1,
      maxRounds,
    };
    const activeRun: ActiveGroupRun = {
      runId, controller, state: initialState, tools: new GroupToolRun(this.toolQueue), keepPartial: true,
    };
    this.activeRuns.set(sessionId, activeRun);

    this.emit(sessionId, runId, { type: "message_start", message: userMessage });
    this.emit(sessionId, runId, { type: "message_end", message: userMessage });
    this.emit(sessionId, runId, { type: "agent_start" });
    this.deps.emitGroupState(initialState);

    // Execute orchestration asynchronously so IPC invoke resolves immediately with runId,
    // while streaming events flow to the renderer cleanly.
    activeRun.settled = this.runLoop({
      host, sessionId, session, config, maxRounds, loadedMembers, history,
      userText, prepared, userMessage, mentionedEmployeeIds, coordination,
      activeRun,
    });

    return { ok: true as const, runId, userMessageId };
  }

  /** Await completion of an active group run (useful for deterministic tests). */
  async sendAndWait(input: GroupSendInput): Promise<{ ok: true; runId: string; userMessageId: string }> {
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
    // Independent reads, kept in member order. A deleted member is skipped.
    const rows = await Promise.all(memberIds.map(async (id): Promise<LoadedEmployee | null> => {
      try {
        const res = await host.call<{ subagent?: UserSubagentRecord | null; body?: string }>(
          "agents.read",
          { id },
        );
        if (!res?.subagent) return null;
        return { profile: employeeProfileFromSubagentRecord(res.subagent), body: res.body ?? "" };
      } catch {
        return null;
      }
    }));
    return rows.filter((row): row is LoadedEmployee => row !== null);
  }

  private emit(sessionId: string, turnId: string, event: AgentEventEnvelope["event"]): void {
    this.deps.emitAgentEvent({
      sessionId,
      turnId,
      ts: Date.now(),
      event,
    });
  }

  /** Publish the terminal state once, only for the run that still owns the session. */
  private finishRun(activeRun: ActiveGroupRun, producedMessageIds: readonly string[], reason: string): void {
    const { sessionId } = activeRun.state;
    if (this.activeRuns.get(sessionId)?.runId !== activeRun.runId) return;
    this.activeRuns.delete(sessionId);
    this.deps.emitGroupState({
      ...activeRun.state,
      running: false,
      activeSpeakerIds: [],
      queuedSpeakerIds: [],
    });
    this.emit(sessionId, activeRun.runId, { type: "agent_end", messageIds: [...producedMessageIds] });
    this.deps.emitSessionsChanged?.({ sessionId, reason });
  }

  private updateRunState(activeRun: ActiveGroupRun, patch: Partial<GroupRunState>): void {
    if (activeRun.controller.signal.aborted || this.activeRuns.get(activeRun.state.sessionId) !== activeRun) return;
    activeRun.state = { ...activeRun.state, ...patch };
    this.deps.emitGroupState(activeRun.state);
  }

  /** Bind one speaker's turn to its run: active/queued bookkeeping and the partial-text policy. */
  private speakerRun(activeRun: ActiveGroupRun, employeeId: string): EmployeeTurnParams["run"] {
    return {
      turnId: activeRun.runId,
      tools: activeRun.tools,
      signal: activeRun.controller.signal,
      keepPartial: () => activeRun.keepPartial,
      onStart: () => this.updateRunState(activeRun, {
        activeSpeakerIds: [...new Set([...activeRun.state.activeSpeakerIds, employeeId])],
        queuedSpeakerIds: activeRun.state.queuedSpeakerIds.filter((id) => id !== employeeId),
        turnsStarted: (activeRun.state.turnsStarted ?? 0) + 1,
      }),
      onEnd: () => this.updateRunState(activeRun, {
        activeSpeakerIds: activeRun.state.activeSpeakerIds.filter((id) => id !== employeeId),
      }),
    };
  }

  /**
   * Regenerate one member's settled reply in place. Every other reply, the
   * request and the transcript order stay as they are; a failed or stopped
   * regeneration keeps the original reply.
   */
  async regenerate(input: { sessionId: string; messageId: string }): Promise<{ ok: true; runId: string }> {
    const sessionId = String(input.sessionId ?? "").trim();
    const messageId = String(input.messageId ?? "").trim();
    if (!sessionId || !messageId) throw invalidArgument("A sessionId and messageId are required");
    const host = this.deps.getHost();
    if (!host) throw new Error("Host process is unavailable");
    const busy = () => Object.assign(new Error("The group is still replying"), { errorCode: "AGENT_BUSY" });
    const active = this.activeRuns.get(sessionId);
    if (this.preparing.has(sessionId) || (active && !active.controller.signal.aborted)) throw busy();
    // A run that was just stopped may still be saving its partial replies.
    await settleWithin(active?.settled, RUN_SETTLE_TIMEOUT_MS);
    if (this.isRunning(sessionId)) throw busy();
    const controller = new AbortController();
    this.preparing.set(sessionId, controller);
    try {
      const session = await loadGroupSession(host, sessionId, messageId);
      controller.signal.throwIfAborted();
      const messages = session.messages ?? [];
      const index = messages.findIndex((message) => message.id === messageId);
      const target = messages[index];
      const employeeId = target?.role === "assistant" && target.status !== "streaming" ? target.senderEmployeeId : undefined;
      if (!target || !employeeId) throw invalidArgument("Only a settled member reply can be regenerated");
      const history = messages.slice(0, index);
      const request = history[history.findLastIndex((message) => message.role === "user" && !message.parentToolCallId)];
      if (!request) throw invalidArgument("The request for this reply is no longer available");
      const config = normalizeGroupChatConfig(session.groupConfig);
      const members = config.memberIds.includes(employeeId) ? await this.loadMembers(host, config.memberIds) : [];
      const loaded = members.find((member) => member.profile.id === employeeId);
      if (!loaded) throw invalidArgument("This member is no longer in the group");

      const userText = groupRoutingText(request);
      const prepared = await replayStoredAttachments(this.deps.dataDir, sessionId, request);
      const turnInput = await prepareGroupInput(host, this.deps.dataDir, session, history, request, prepared, userText,
        controller.signal);
      const references = await groupReferences(host, sessionId, config, userText);
      controller.signal.throwIfAborted();

      const route = target.routeMeta;
      const kind: GroupRouteKind = route?.kind ?? "direct";
      const round = route?.round ?? 1;
      const maxRounds = route?.maxRounds ?? 1;
      const routeMeta: GroupRouteMeta = { kind, round, maxRounds, ...(route?.reason ? { reason: route.reason } : {}) };
      const runId = target.turnId?.trim() || `group-run:${randomUUID()}`;
      const state: GroupRunState = {
        sessionId, running: true, activeSpeakerIds: [], queuedSpeakerIds: [employeeId],
        completedSpeakerIds: [], failedSpeakerIds: [], turnsStarted: 0, maxTurns: 1, round, maxRounds,
      };
      const activeRun: ActiveGroupRun = {
        runId, controller, state, tools: new GroupToolRun(this.toolQueue), keepPartial: false,
      };
      this.activeRuns.set(sessionId, activeRun);
      this.emit(sessionId, runId, { type: "agent_start" });
      this.deps.emitGroupState(state);

      activeRun.settled = (async () => {
        const produced: string[] = [];
        try {
          const message = await runEmployeeTurn(this.deps, {
            host, sessionId, session, config, loaded, historySnapshot: history, references,
            peerRoster: rosterLine(members.map((member) => member.profile)), queryHint: userText,
            routeMeta, round, maxRounds, instruction: regenerateInstruction(kind), input: turnInput,
            allowHandoff: false, run: this.speakerRun(activeRun, employeeId), replace: target,
          });
          if (message) {
            produced.push(message.id);
            this.updateRunState(activeRun, { completedSpeakerIds: [employeeId] });
          }
        } catch (error) {
          if (!controller.signal.aborted && !isAbortError(error)) {
            console.warn("Group regenerate failed:", error instanceof Error ? error.message : String(error));
            activeRun.state = { ...activeRun.state, failedSpeakerIds: [employeeId], notice: "regenerateFailed" };
          }
        } finally {
          this.finishRun(activeRun, produced, "group-regenerate");
        }
      })();
      return { ok: true as const, runId };
    } finally {
      if (this.preparing.get(sessionId) === controller) this.preparing.delete(sessionId);
    }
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
    userMessage: UiMessage;
    prepared: PreparedPromptAttachment[];
    mentionedEmployeeIds: readonly string[];
    coordination: GroupCoordination | null;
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
      mentionedEmployeeIds, coordination,
      activeRun,
    } = params;
    const { signal } = activeRun.controller;
    const membersById = new Map(loadedMembers.map((m) => [m.profile.id, m]));
    const profiles = loadedMembers.map((m) => m.profile);
    const maxTurns = config.maxTurns ?? DEFAULT_GROUP_MAX_TURNS;
    const peerRoster = rosterLine(coordination ? coordination.roster.slice(0, maxTurns) : profiles);
    const alreadySpokenIds: string[] = [];
    const intended = new Set(coordination?.roster.map(m => m.id));
    const producedMessageIds: string[] = [];
    const participation = groupParticipationHistory(session.messages ?? []);
    let input: GroupInput | undefined;
    let references: GroupReferences | undefined;
    let handoffIds: string[] = [];
    // Speakers already running finish; the ceiling only stops new starts.
    const tokenCeiling = config.maxRunTokens;
    const overTokenBudget = () => Boolean(tokenCeiling && (activeRun.state.tokensUsed ?? 0) >= tokenCeiling);
    const spend = (usage: UiMessage["usage"] | undefined) => {
      if (!tokenCeiling || !usage?.totalTokens || this.activeRuns.get(sessionId) !== activeRun) return;
      this.updateRunState(activeRun, { tokensUsed: (activeRun.state.tokensUsed ?? 0) + usage.totalTokens });
    };
    const stopForTokens = () => {
      if (!overTokenBudget()) return false;
      this.updateRunState(activeRun, { notice: "tokenLimit", queuedSpeakerIds: [] });
      return true;
    };

    const llmRouter: LightweightRouterFn = async (routerInput) => {
      if (signal.aborted) return null;
      const launch = await this.deps.resolveEmployeeLaunch({ sessionId, session });
      if (signal.aborted) return null;
      const context = routerContext(launch.provider, config, buildSupervisorPrompt(routerInput), routerInput.recentTranscript, routerInput.userText);
      if (!context) return null;
      const res = await this.deps.completeTurn(
        launch.provider, context,
        "off",
        {
          signal,
          maxOutputTokens: 220,
          sessionId: groupAffinitySessionId(sessionId, "__router__"),
        },
      );
      // Routing spends the same budget as replies, even when it is discarded.
      spend(res.usage);
      return parseRouterJsonResponse(res.text);
    };

    try {
      for (let round = 1; round <= maxRounds; round += 1) {
        if (signal.aborted || stopForTokens()) break;
        const remainingTurns = maxTurns - (activeRun.state.turnsStarted ?? 0);
        if (remainingTurns <= 0) break;

        const plan = await planGroupRound({
          config,
          members: profiles,
          userText,
          mentionedEmployeeIds,
          coordination,
          handoffIds,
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
        if (!coordination) {
          const wholeGroup = plan.routeKind === "broadcast" || (config.mode !== "discuss" && plan.routeKind !== "mention");
          for (const id of wholeGroup ? config.memberIds : plan.speakers.map((m) => m.id)) intended.add(id);
        }
        const admitted = plan.speakers.slice(0, remainingTurns);
        const limited = admitted.length < plan.speakers.length ||
          (admitted.length === remainingTurns && !plan.doneAfterRound && round < maxRounds);
        this.updateRunState(activeRun, {
          round,
          routeKind: plan.routeKind,
          queuedSpeakerIds: admitted.map((s) => s.id),
          notice: limited ? "turnLimit" : plan.notice,
        });

        const roundInput = input ??= await prepareGroupInput(host, this.deps.dataDir, session, history,
          params.userMessage, params.prepared, userText, signal);
        const roundReferences = references ??= await groupReferences(host, sessionId, config, userText);
        if (signal.aborted) break;
        const allowHandoff = Boolean(plan.allowHandoff && !limited && round < maxRounds && admitted.length < remainingTurns);

        const runOne = async (emp: EmployeeProfile): Promise<UiMessage | null> => {
          if (signal.aborted) return null;
          const loaded = membersById.get(emp.id);
          if (!loaded) return null;
          const routeMeta: GroupRouteMeta = {
            kind: plan.routeKind,
            round,
            maxRounds,
            ...(plan.reason ? { reason: plan.reason } : {}),
          };

          const msg = await runEmployeeTurn(this.deps, {
            host, sessionId, session, config, loaded, historySnapshot: [...history],
            peerRoster, queryHint: userText, routeMeta, round, maxRounds, references: roundReferences,
            instruction: plan.instruction, input: roundInput, allowHandoff, run: this.speakerRun(activeRun, emp.id),
          });
          spend(msg?.usage);
          if (msg) {
            const completed = new Set(activeRun.state.completedSpeakerIds);
            const failed = new Set(activeRun.state.failedSpeakerIds);
            completed.delete(emp.id);
            failed.delete(emp.id);
            (msg.status === "error" ? failed : completed).add(emp.id);
            this.updateRunState(activeRun, { completedSpeakerIds: [...completed], failedSpeakerIds: [...failed] });
          }
          return msg;
        };

        // Keep one history snapshot for the entire round, including later batches.
        const roundResults: Array<UiMessage | null> = [];
        const width = plan.parallel ? MAX_GROUP_PARALLEL_SPEAKERS : 1;
        for (let i = 0; i < admitted.length && !signal.aborted; i += width) {
          if (stopForTokens()) break;
          const batch = admitted.slice(i, i + width);
          roundResults.push(...await Promise.all(batch.map(runOne)));
        }

        for (const msg of roundResults) {
          if (msg) {
            history.push(msg);
            producedMessageIds.push(msg.id);
            if (msg.status === "complete" && msg.senderEmployeeId) alreadySpokenIds.push(msg.senderEmployeeId);
          }
        }

        handoffIds = allowHandoff ? employeeHandoff(roundResults, profiles, config, alreadySpokenIds) : [];
        if ((plan.doneAfterRound && !handoffIds.length) || signal.aborted || limited) break;
        // A brief is required to start the crew. Later specialists may still contribute if a peer fails.
        const needsReply = coordination ? round === 1 : config.mode === "discuss";
        if (needsReply && !roundResults.some((msg) => msg?.status === "complete")) break;
      }
      const attempted = new Set([...alreadySpokenIds, ...(activeRun.state.failedSpeakerIds ?? [])]);
      const skippedSpeakerIds = [...intended].filter((id) => !config.mutedIds?.includes(id) && !attempted.has(id));
      if (!signal.aborted && skippedSpeakerIds.length) {
        this.updateRunState(activeRun, { skippedSpeakerIds, notice: activeRun.state.notice ?? "skippedTargets" });
      }
    } catch (error) {
      // Routing, input or lookup failures must end the run visibly, never as an unhandled rejection.
      if (!signal.aborted && !isAbortError(error)) {
        console.warn("Group run failed:", error instanceof Error ? error.message : String(error));
        activeRun.state = { ...activeRun.state, notice: "runFailed" };
      }
    } finally {
      this.finishRun(activeRun, producedMessageIds, "group-turn-complete");
    }
  }
}
