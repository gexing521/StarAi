import { randomUUID } from "node:crypto";
import type { GroupProtocolSignals } from "@pi-desktop/agent-runtime";
import { GroupToolQueue, GroupToolRun } from "./group-tools.ts";
import type { ActiveGroupRun, GroupOrchestratorDeps, GroupSendInput, GroupStopReason } from "./group-deps.ts";
import {
  DEFAULT_GROUP_MAX_TURNS, MAX_GROUP_PARALLEL_SPEAKERS, normalizeGroupChatConfig, usesContinuousHandoff,
  type AgentEventEnvelope, type EmployeeProfile,
  type GroupChatConfig, type GroupRouteKind, type GroupRouteMeta, type GroupRunState,
  type SessionDetail, type UiMessage,
} from "@pi-desktop/shared";
import { composerReferenceProject } from "../composer-file-references.ts";
import { preparePromptAttachments, type PreparedPromptAttachment } from "../prompt-attachments.ts";
import { resolveSessionReferences } from "../session-references.ts";
import { prepareGroupInput, replayStoredAttachments, type GroupInput } from "./group-input.ts";
import { formatRecentTranscriptForRouter, groupRoutingText, regenerateInstruction, rosterLine } from "./group-prompt.ts";
import { parseEmployeeModelPin } from "./employee-prompt-helper.ts";
import { requestGroupDecision, discussionRouter } from "./group-decision.ts";
import { handoffSupervisor } from "./group-supervision.ts";
import { groupReferences, type GroupReferences } from "./group-memory.ts";
import type { KnowledgeHostClient } from "./employee-knowledge-service.ts";
import { employeeHandoff, planGroupRound } from "./group-router.ts";
import { groupParticipationHistory, type GroupParticipationHistory } from "./group-discussion.ts";
import { scopeTransfer, settleHandoff } from "./group-handoff.ts";
import { isNamedHandoffTask, relayCue, requestsRelayReview, retryRelayCue } from "./group-relay-cue.ts";
import { relayHistory, relayRoute, splitRelayTargets } from "./group-return-review.ts";
import { planCoordination, type GroupCoordination } from "./group-coordination.ts";
import { checkGoalLaunch, goalCoordination, goalFileError } from "./group-goal.ts";
import { isAbortError, isRetriableGroupTurnError } from "./group-errors.ts";
import { groupRunFailed, GroupRunLedgerStore } from "./group-ledger.ts";
import { groupTokenBudget } from "./group-usage.ts";
import { applyRoundProtocol } from "./group-protocol.ts";
import {
  GroupResumeCursor, initialRunState, latestRequestIndex, plannedRounds, resumeAfterRun, resumeConfigKey, resumeSchedule, type GroupResume,
} from "./group-resume.ts";
import {
  RUN_SETTLE_TIMEOUT_MS, groupBusyError, groupDeliveryRoot, invalidArgument, loadGroupMembers, loadGroupSession, loadRelaySession, settleWithin, truncateGroupRevision,
} from "./group-session.ts";
import { groupRoundOutcome } from "./group-round-outcome.ts";
import { productionOutputCheck, settleTaskBoard } from "./group-task-board.ts";
import {
  groupAffinitySessionId, runEmployeeTurn, type EmployeeTurnParams, type LoadedEmployee,
} from "./group-employee-turn.ts";

export { groupAffinitySessionId, isRetriableGroupTurnError };

export type { GroupCompletionFn, GroupOrchestratorDeps, ResolvedGroupLaunch } from "./group-deps.ts";

export class GroupOrchestrator {
  private readonly deps: GroupOrchestratorDeps;
  private readonly activeRuns = new Map<string, ActiveGroupRun>();
  private readonly preparing = new Map<string, AbortController>();
  private readonly preparations = new Map<string, Promise<unknown>>();
  private readonly toolQueue = new GroupToolQueue();
  private readonly ledger = new GroupRunLedgerStore(this.toolQueue);
  private get resumes() { return this.ledger.resumes; }
  private get waiting() { return this.ledger.waiting; }
  constructor(deps: GroupOrchestratorDeps) { this.deps = deps; }
  /** Restore paused/waiting runs from the SQLite run ledger after restart. */
  async hydrateFromHost(): Promise<GroupRunState[]> { await this.ledger.hydrateAll(this.deps.getHost(), id => this.isRunning(id)); return this.runStates(); }
  private persistRun(activeRun: ActiveGroupRun, allowReplace = false): void { this.ledger.persist(this.deps.getHost(), activeRun, allowReplace); }
  private stampState(activeRun: ActiveGroupRun, state: GroupRunState): GroupRunState { activeRun.seq += 1; return { ...state, runId: activeRun.runId, seq: activeRun.seq, updatedAt: Date.now() }; }
  liveRunSnapshot(sessionId: string) { const run = this.activeRuns.get(sessionId); return run ? { state: run.state, toolState: run.tools.snapshot() } : undefined; }
  stopAll() {
    for (const id of new Set([...this.preparing.keys(), ...this.activeRuns.keys()])) this.stop(id);
    this.waiting.clear();
    this.ledger.questions.clear();
  }

  isRunning(sessionId: string): boolean {
    return this.preparing.has(sessionId) || this.activeRuns.has(sessionId);
  }

  /** Reload exposes pending user questions as well as active and resumable runs. */
  runStates(): GroupRunState[] {
    const states = new Map(this.ledger.questions);
    for (const [sessionId, resume] of this.resumes) states.set(sessionId, resume.state);
    for (const [sessionId, run] of this.activeRuns) {
      if (run.controller.signal.aborted) continue;
      states.set(sessionId, run.state);
    }
    return [...states.values()];
  }

  stop(sessionId: string, reason: GroupStopReason = "stop"): boolean {
    const preparing = this.preparing.get(sessionId);
    preparing?.abort();
    const active = this.activeRuns.get(sessionId);
    if (!active) return !!preparing;
    active.keepPartial &&= reason !== "truncate";
    // The latest reason wins: a Stop followed by a new message is not resumable.
    active.stopReason = reason;
    active.controller.abort();
    // Only an explicit Stop says "Discussion stopped"; an interjection or a
    // revision is followed by its own run straight away.
    const next: GroupRunState = { ...active.state, running: false, activeSpeakerIds: [], queuedSpeakerIds: [] };
    if (next.tasks) next.tasks = next.tasks.map(task => task.status === "running" ? { ...task, status: "pending" } : task);
    delete next.notice;
    delete next.retrying;
    if (reason === "stop") next.notice = "stopped";
    active.state = this.stampState(active, next);
    this.deps.emitGroupState(active.state);
    this.persistRun(active);
    return true;
  }

  /** A change to who speaks when withdraws a stale Continue; a running request then offers none. */
  configChanged(sessionId: string, config: GroupChatConfig): void {
    const key = resumeConfigKey(normalizeGroupChatConfig(config));
    const request = this.activeRuns.get(sessionId)?.request;
    if (request) request.configKey = key;
    if (this.waiting.get(sessionId)?.configKey !== key) this.waiting.delete(sessionId);
    const resume = this.resumes.get(sessionId);
    if (resume && resume.configKey !== key) this.withdraw(sessionId, resume);
    if (!this.activeRuns.has(sessionId) && !this.resumes.has(sessionId) && !this.waiting.has(sessionId)) {
      this.ledger.clear(this.deps.getHost(), sessionId);
    }
  }

  /** Drop a continuation and tell every renderer its offer is gone. */
  private withdraw(sessionId: string, resume: GroupResume): void {
    if (this.resumes.get(sessionId) !== resume) return;
    this.resumes.delete(sessionId);
    this.deps.emitGroupState({ ...resume.state, resumable: false });
    if (!resume.waitReviewKey) this.ledger.clear(this.deps.getHost(), sessionId);
  }

  async send(input: GroupSendInput): Promise<{ ok: true; runId: string; userMessageId: string }> {
    const sessionId = String(input.sessionId ?? "").trim();
    const text = String(input.text ?? "").trim();
    if (!sessionId || (!text && !input.attachments?.length)) throw new Error("A sessionId and message text or attachments are required");
    if (input.goalPlan !== undefined) checkGoalLaunch(input, this.isRunning(sessionId));
    const host = this.deps.getHost();
    if (!host) throw new Error("Host process is unavailable");

    // A routine may wait for a turn, but never interject, consume an answer or discard a continuation.
    if (input.routine) {
      while (this.isRunning(sessionId)) {
        const pending = this.preparations.get(sessionId) ?? this.activeRuns.get(sessionId)?.settled;
        if (!pending) throw groupBusyError();
        await pending.catch(() => undefined);
        if (!input.routine.isCurrent()) throw new Error("scheduled runtime stopped");
      }
    }
    // A Stop or interjection can arrive during session/attachment preparation.
    const earlier = this.preparations.get(sessionId);
    // A new message answers itself; an older request can no longer be continued.
    if (!input.routine && input.goalPlan === undefined) {
      this.resumes.delete(sessionId);
      this.stop(sessionId, input.truncateFromMessageId?.trim() ? "truncate" : "send");
    }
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
    const goal = input.goalPlan !== undefined;
    if (goal && (session.messages.length || session.messageCount || session.hasMoreBefore || session.hasMoreAfter)) throw invalidArgument("This group already started");
    // Validate and snapshot the sources before truncating any previous revision.
    const prepared = await preparePromptAttachments(
      this.deps.dataDir, sessionId, composerReferenceProject(session), input.attachments ?? [], "mixed", text,
    ).catch(error => { throw goal ? goalFileError(error) : error; });
    controller.signal.throwIfAborted();

    let revisionMeta: Awaited<ReturnType<typeof truncateGroupRevision>>["revisionMeta"];
    const truncateFromMessageId = input.truncateFromMessageId?.trim();
    if (truncateFromMessageId) {
      const truncated = await truncateGroupRevision(host, sessionId, truncateFromMessageId, controller.signal);
      session = truncated.session;
      revisionMeta = truncated.revisionMeta;
    }

    const config = normalizeGroupChatConfig(session.groupConfig);
    const loadedMembers = await loadGroupMembers(host, config.memberIds, goal ? session : undefined);
    if (!goal && !loadedMembers.length) throw new Error("No valid AI employees found in this group");

    const runId = `group-run:${randomUUID()}`;
    const userMessageId = `msg-user:${randomUUID()}`;
    const userMessage: UiMessage = {
      id: userMessageId, role: "user", content: text,
      ...(prepared.length ? { attachments: prepared.map((item) => item.message) } : {}),
      createdAt: new Date().toISOString(), status: "complete",
      ...(revisionMeta ? {
        revisionRootId: revisionMeta.rootUserId,
        revisionCount: revisionMeta.revisionCount,
        activeRevision: revisionMeta.activeRevision,
      } : {}),
    };

    const userText = groupRoutingText(userMessage);
    const mentionedEmployeeIds = input.mentionedEmployeeIds ?? [];
    const profiles = loadedMembers.map((m) => m.profile);
    const coordination = goal ? goalCoordination(input.goalPlan, config, profiles, text)
      : planCoordination({ config, members: profiles, userText, mentionedEmployeeIds });
    const deliveryRoot = await groupDeliveryRoot(host, this.deps.dataDir, session, coordination?.board);
    const maxRounds = plannedRounds(config, coordination, profiles);
    const references = await resolveSessionReferences({ host, sessionId, projectPath: session.projectPath, content: userText });
    if (references.length) userMessage.attachments = [...(userMessage.attachments ?? []), ...references];
    const participation = groupParticipationHistory(session.messages ?? [], profiles);
    // On cold start, validate a pending question against the tail before appending its answer.
    await this.ledger.ensureSession(host, sessionId, id => this.activeRuns.has(id));
    if (input.routine) {
      if (!input.routine.isCurrent()) throw new Error("scheduled runtime stopped");
      if (this.resumes.has(sessionId) || this.waiting.has(sessionId) || this.ledger.questions.has(sessionId) ||
          participation.awaiting?.length) throw groupBusyError();
    }
    if (!truncateFromMessageId) controller.signal.throwIfAborted();
    await host.call("session.appendMessage", { sessionId, message: userMessage });

    const history: UiMessage[] = [...(session.messages ?? []), userMessage];
    this.resumes.delete(sessionId);
    const wait = this.waiting.get(sessionId);
    this.waiting.delete(sessionId);
    if (wait && !truncateFromMessageId && wait.lastId === session.messages?.at(-1)?.id &&
        wait.configKey === resumeConfigKey(config) && !participation.awaiting?.length) {
      participation.awaiting = [wait.owner];
      participation.pending = { askerId: wait.owner, directed: true };
    }
    const initialState = initialRunState(sessionId, config, maxRounds);
    if (coordination?.board) initialState.tasks = coordination.board.snapshot();
    const activeRun: ActiveGroupRun = {
      runId, seq: 0, controller, state: initialState, tools: new GroupToolRun(this.toolQueue), keepPartial: true,
      onFinished: input.routine?.onFinished,
      request: { id: userMessageId, mentionedEmployeeIds, configKey: resumeConfigKey(config) },
    };
    activeRun.state = this.stampState(activeRun, initialState);
    this.activeRuns.set(sessionId, activeRun);
    this.persistRun(activeRun, true);

    this.emit(sessionId, runId, { type: "message_start", message: userMessage });
    this.emit(sessionId, runId, { type: "message_end", message: userMessage });
    this.emit(sessionId, runId, { type: "agent_start" });
    this.deps.emitGroupState(activeRun.state);

    // Execute orchestration asynchronously so IPC invoke resolves immediately with runId,
    // while streaming events flow to the renderer cleanly.
    activeRun.settled = this.runLoop({
      host, sessionId, session, config, maxRounds, loadedMembers, history, deliveryRoot,
      userText, prepared, userMessage, mentionedEmployeeIds, coordination, participation, activeRun,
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

  private emit(sessionId: string, turnId: string, event: AgentEventEnvelope["event"]): void {
    this.deps.emitAgentEvent({ sessionId, turnId, ts: Date.now(), event });
  }

  /** Publish the terminal state once, only for the run that still owns the session. */
  private finishRun(activeRun: ActiveGroupRun, producedMessageIds: readonly string[], reason: string): void {
    const { sessionId } = activeRun.state;
    if (this.activeRuns.get(sessionId) !== activeRun) return activeRun.onFinished?.("aborted");
    this.activeRuns.delete(sessionId);
    const terminal: GroupRunState = this.stampState(activeRun, {
      ...activeRun.state, running: false, activeSpeakerIds: [], queuedSpeakerIds: [],
    });
    delete terminal.retrying;
    activeRun.state = terminal;
    this.persistRun(activeRun);
    this.deps.emitGroupState(terminal);
    this.emit(sessionId, activeRun.runId, { type: "agent_end", messageIds: [...producedMessageIds] });
    this.deps.emitSessionsChanged?.({ sessionId, reason });
    activeRun.onFinished?.(activeRun.controller.signal.aborted ? "aborted" : groupRunFailed(terminal) ? "error" : "completed");
  }

  private updateRunState(activeRun: ActiveGroupRun, patch: Partial<GroupRunState>): void {
    if (activeRun.controller.signal.aborted || this.activeRuns.get(activeRun.state.sessionId) !== activeRun) return;
    activeRun.state = this.stampState(activeRun, { ...activeRun.state, ...patch });
    if (patch.turnsStarted !== undefined) this.persistRun(activeRun);
    this.deps.emitGroupState(activeRun.state);
  }

  private async whenIdle(sessionId: string): Promise<void> {
    const active = this.activeRuns.get(sessionId);
    if (this.preparing.has(sessionId) || (active && !active.controller.signal.aborted)) throw groupBusyError();
    await settleWithin(active?.settled, RUN_SETTLE_TIMEOUT_MS);
    if (this.isRunning(sessionId)) throw groupBusyError();
  }

  private speakerRun(activeRun: ActiveGroupRun, employeeId: string): EmployeeTurnParams["run"] {
    const { sessionId } = activeRun.state;
    return {
      turnId: activeRun.runId,
      tools: activeRun.tools,
      signal: activeRun.controller.signal,
      keepPartial: () => activeRun.keepPartial,
      isCurrent: () => this.activeRuns.get(sessionId) === activeRun,
      onRetry: (retrying) => this.updateRunState(activeRun, { retrying: retrying ? { employeeId, ...retrying } : undefined }),
      onStart: () => this.updateRunState(activeRun, {
        activeSpeakerIds: [...new Set([...activeRun.state.activeSpeakerIds, employeeId])],
        queuedSpeakerIds: activeRun.state.queuedSpeakerIds.filter((id) => id !== employeeId),
        turnsStarted: (activeRun.state.turnsStarted ?? 0) + 1,
      }),
      onEnd: () => this.updateRunState(activeRun, {
        activeSpeakerIds: activeRun.state.activeSpeakerIds.filter((id) => id !== employeeId),
        retrying: activeRun.state.retrying?.employeeId === employeeId ? undefined : activeRun.state.retrying,
      }),
    };
  }

  /** Replace in place. Only a failed tail for a continuation cue rejoins the live scheduler. */
  async regenerate(input: { sessionId: string; messageId: string }): Promise<{ ok: true; runId: string }> {
    const sessionId = String(input.sessionId ?? "").trim();
    const messageId = String(input.messageId ?? "").trim();
    if (!sessionId || !messageId) throw invalidArgument("A sessionId and messageId are required");
    const host = this.deps.getHost();
    if (!host) throw new Error("Host process is unavailable");
    await this.whenIdle(sessionId);
    const controller = new AbortController();
    this.preparing.set(sessionId, controller);
    try {
      const session = await loadRelaySession(host, sessionId, controller.signal, messageId);
      controller.signal.throwIfAborted();
      const messages = session.messages ?? [];
      const index = messages.findIndex((message) => message.id === messageId);
      const target = messages[index];
      const employeeId = target?.role === "assistant" && target.status !== "streaming" ? target.senderEmployeeId : undefined;
      if (!target || !employeeId) throw invalidArgument("Only a settled member reply can be regenerated");
      const history = messages.slice(0, index);
      const request = history[latestRequestIndex(history)];
      if (!request) throw invalidArgument("The request for this reply is no longer available");
      const config = normalizeGroupChatConfig(session.groupConfig);
      const members = config.memberIds.includes(employeeId) ? await loadGroupMembers(host, config.memberIds) : [];
      const loaded = members.find((member) => member.profile.id === employeeId);
      if (!loaded) throw invalidArgument("This member is no longer in the group");

      const profiles = members.map(m => m.profile);
      const retryCue = retryRelayCue(session, config, profiles, request, target, history);
      const userText = groupRoutingText(request);
      const prepared = await replayStoredAttachments(this.deps.dataDir, sessionId, request);
      const turnInput = await prepareGroupInput(host, this.deps.dataDir, session, history, request, prepared, userText, controller.signal);
      const references = await groupReferences(host, sessionId, config, userText);
      controller.signal.throwIfAborted();
      const route = target.routeMeta;
      const kind: GroupRouteKind = route?.kind ?? "direct";
      const round = route?.round ?? 1;
      const maxRounds = retryCue ? plannedRounds(config, null, profiles) : route?.continuousHandoff ? Infinity : route?.maxRounds ?? 1;
      const routeMeta: GroupRouteMeta = { kind, ...relayRoute(round, maxRounds), brief: route?.brief, directed: route?.directed,
        ...(route?.returnReview || route?.returnRevision ? { returnReview: true } : {}),
        ...(route?.reason ? { reason: route.reason } : {}) };
      const runId = target.turnId?.trim() || `group-run:${randomUUID()}`;
      const state = initialRunState(sessionId, retryCue ? config : undefined, maxRounds, round);
      state.queuedSpeakerIds = [employeeId];
      const activeRun: ActiveGroupRun = {
        runId, seq: 0, controller, state, tools: new GroupToolRun(this.toolQueue), keepPartial: false,
        ...(retryCue ? { request: { id: request.id, mentionedEmployeeIds: [employeeId], configKey: resumeConfigKey(config) } } : {}),
      };
      activeRun.state = this.stampState(activeRun, state);
      this.resumes.delete(sessionId);
      this.activeRuns.set(sessionId, activeRun);
      this.persistRun(activeRun, true);
      this.emit(sessionId, runId, { type: "agent_start" });
      this.deps.emitGroupState(activeRun.state);

      activeRun.settled = retryCue ? this.runLoop({
        host, sessionId, session, config, maxRounds, loadedMembers: members, history, userText, userMessage: request,
        prepared, mentionedEmployeeIds: [employeeId], coordination: null, participation: retryCue, activeRun,
        retry: { target, turnInput, references },
      }) : (async () => {
        const produced: string[] = [];
        try {
          const message = await runEmployeeTurn(this.deps, {
            host, sessionId, session, config, loaded, historySnapshot: history, references,
            peerRoster: rosterLine(profiles), queryHint: userText, members: profiles,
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

  /**
   * Continue a stopped or budget-limited run for its own request, without a
   * new user message. It plans the round it left off again; members that
   * finished that round are not asked again. Turn and token budgets start
   * fresh, as they would for a new message.
   */
  async continue(input: { sessionId: string }): Promise<{ ok: true; runId: string }> {
    const sessionId = String(input.sessionId ?? "").trim();
    if (!sessionId) throw invalidArgument("A sessionId is required");
    const host = this.deps.getHost();
    if (!host) throw new Error("Host process is unavailable");
    await this.whenIdle(sessionId);
    await this.ledger.ensureSession(host, sessionId, id => this.activeRuns.has(id));
    const resume = this.resumes.get(sessionId);
    if (!resume) throw invalidArgument("There is nothing to continue");
    const controller = new AbortController();
    this.preparing.set(sessionId, controller);
    try {
      const session = await loadRelaySession(host, sessionId, controller.signal);
      const { messages } = session;
      const config = normalizeGroupChatConfig(session.groupConfig);
      const loadedMembers = await loadGroupMembers(host, config.memberIds, resume.tasks?.at(-1)?.goalReview ? session : undefined);
      controller.signal.throwIfAborted();
      const profiles = loadedMembers.map(m => m.profile);
      const valid = await this.ledger.matchesWait(host, session, profiles, resume);
      controller.signal.throwIfAborted();
      const schedule = valid && !session.hasMoreAfter && resumeSchedule(config, profiles, resume, messages);
      if (!schedule) {
        // An edit, a deletion or a changed roster made the stopped plan meaningless.
        this.withdraw(sessionId, resume);
        throw invalidArgument("The conversation changed since it stopped");
      }
      const { request, requestIndex, userText, coordination, maxRounds } = schedule;
      const deliveryRoot = await groupDeliveryRoot(host, this.deps.dataDir, session, coordination?.board);
      const prepared = await replayStoredAttachments(this.deps.dataDir, sessionId, request);
      // Keep the continuation if a Stop or a new message arrives before the run starts.
      controller.signal.throwIfAborted();
      this.resumes.delete(sessionId);

      const runId = `group-run:${randomUUID()}`;
      const state: GroupRunState = {
        ...initialRunState(sessionId, config, maxRounds, resume.round),
        completedSpeakerIds: [...new Set(resume.alreadySpokenIds)], ...(resume.tasks ? { tasks: resume.tasks } : {}),
      };
      const activeRun: ActiveGroupRun = {
        runId, seq: 0, controller, state, tools: resume.tools ?? new GroupToolRun(this.toolQueue), keepPartial: true,
        request: { id: request.id, mentionedEmployeeIds: resume.mentionedEmployeeIds, configKey: resume.configKey },
      };
      activeRun.state = this.stampState(activeRun, state);
      this.activeRuns.set(sessionId, activeRun);
      this.persistRun(activeRun, true);
      this.emit(sessionId, runId, { type: "agent_start" });
      this.deps.emitGroupState(activeRun.state);
      activeRun.settled = this.runLoop({
        host, sessionId, session, config, maxRounds, loadedMembers, history: [...messages], deliveryRoot,
        userText, prepared, userMessage: request, mentionedEmployeeIds: resume.mentionedEmployeeIds, coordination,
        participation: groupParticipationHistory(messages.slice(0, requestIndex), profiles),
        resume, activeRun,
      });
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
    deliveryRoot?: string;
    /** Who spoke before this request, for collective follow-ups and fair ordering. */
    participation: GroupParticipationHistory;
    /** Pick up a stopped run of the same request instead of starting at round 1. */
    resume?: GroupResume;
    retry?: { target: UiMessage; turnInput: GroupInput; references: GroupReferences };
    activeRun: ActiveGroupRun;
  }): Promise<void> {
    const { host, sessionId, session, config, loadedMembers, history, userText, mentionedEmployeeIds,
      participation, resume, activeRun, retry, deliveryRoot = session.projectPath } = params;
    const { signal } = activeRun.controller;
    let coordination = params.coordination;
    let maxRounds = params.maxRounds;
    const membersById = new Map(loadedMembers.map((m) => [m.profile.id, m]));
    const profiles = loadedMembers.map((m) => m.profile);
    const continuous = usesContinuousHandoff(config);
    let postPlan = resume?.postPlan;
    const maxTurns = continuous ? Infinity : config.maxTurns ?? DEFAULT_GROUP_MAX_TURNS;
    const peerRoster = rosterLine(coordination ? coordination.roster.slice(0, maxTurns) : profiles);
    const cue = !coordination ? relayCue(config, profiles, params.userMessage, mentionedEmployeeIds, participation, history) : undefined;
    const namedTask = !coordination && !cue && isNamedHandoffTask(config, profiles, userText, mentionedEmployeeIds, participation);
    const awaiting = !namedTask && !!participation.awaiting?.length;
    const relay = relayHistory(cue, history, params.userMessage);
    const alreadySpokenIds: string[] = [...(resume?.alreadySpokenIds ?? relay.priorOwners)];
    const intended = new Set([...(coordination?.roster.map(m => m.id) ?? []), ...(resume?.intended ?? [])]);
    const producedMessageIds: string[] = [];
    let input = retry?.turnInput;
    let references = retry?.references;
    let handoffIds: string[] = [...(resume?.handoffIds ?? [])];
    let closing = resume?.closing ?? false;
    const cursor = new GroupResumeCursor(resume ?? { round: relay.firstRound, spokenInRound: [] });
    const { spend, overTokenBudget, stopForTokens } = groupTokenBudget(() => activeRun.state, patch => this.updateRunState(activeRun, patch));

    const leaderProfile = profiles.find((m) => m.id === config.leaderId) ?? profiles[0];
    const leaderPin = leaderProfile ? parseEmployeeModelPin(leaderProfile.model) : undefined;
    const request = requestGroupDecision(this.deps, session, config, signal, spend, leaderPin ?? undefined, overTokenBudget);
    const llmRouter = config.mode === "discuss" ? discussionRouter(request) : undefined;
    const current = () => this.activeRuns.get(sessionId) === activeRun && !signal.aborted &&
      activeRun.request?.configKey === resumeConfigKey(config);
    const supervisor = handoffSupervisor({ sessionId, userText, cue, members: profiles, continuous,
      pendingCueReview: resume ? resume.pendingCueReview : cue?.review?.id,
      supervised: resume?.supervised, reviewRequired: resume?.reviewRequired, pendingSuggestion: resume ? resume.pendingSuggestion : cue?.suggested,
      signal, request, current, overBudget: overTokenBudget, record: this.deps.recordDecision,
      projectPath: deliveryRoot, deliveryTasks: () => activeRun.state.tasks,
      roster: profiles.filter(m => m.enabled !== false && !config.mutedIds?.includes(m.id)) });
    const { replies } = relay;
    const settle = (round: number, remainingTurns: number, eligible: boolean, suggested?: string, brief?: boolean) =>
      supervisor.settle({ round, brief, replies: replies(), remainingTurns, suggested, coordination, intended, tools: activeRun.tools, eligible,
        publish: patch => this.updateRunState(activeRun, patch),
        onWait: owner => this.waiting.set(sessionId, { lastId: history.at(-1)!.id, owner, configKey: resumeConfigKey(config) }),
      });

    try {
      if (requestsRelayReview(config, params.userMessage, mentionedEmployeeIds) && (!cue?.review || maxRounds < 2)) {
        // A review command does not answer a question. Keep the next answer bound to its owner.
        if (participation.awaiting?.length === 1) this.waiting.set(sessionId, {
          lastId: params.userMessage.id, owner: participation.awaiting[0], configKey: resumeConfigKey(config),
        });
        this.updateRunState(activeRun, { notice: participation.awaiting?.length ? "awaitingUser" : "noTargets",
          awaitingSpeakerIds: participation.awaiting });
        return;
      }
      for (let round = cursor.firstRound; round <= maxRounds || supervisor.pendingCueReview; round += 1) {
        cursor.enter(round);
        if (signal.aborted || stopForTokens() || (config.mode === "handoff" && !current())) break;
        const remainingTurns = maxTurns - (activeRun.state.turnsStarted ?? 0);
        if (remainingTurns <= 0) break;
        if (supervisor.pendingCueReview) {
          const step = await settle(round - 1, remainingTurns, true, supervisor.pendingSuggestion ?? handoffIds[0],
            replies().at(-1)?.routeMeta?.brief);
          if (!current() || step.kind === "pause") break;
          if (step.kind === "board") { coordination = step.coordination; handoffIds = []; }
          if (step.kind === "assign") handoffIds = [step.next];
          if (step.kind === "end" || (!coordination && !handoffIds.length)) { cursor.exhausted = true; break; }
          if (stopForTokens()) break;
        }

        const attemptedIds = config.mode === "handoff" ? replies()
          .flatMap(m => m.senderEmployeeId && m.status === "error" ? [m.senderEmployeeId] : []).concat(alreadySpokenIds) : alreadySpokenIds;
        const plan = await planGroupRound({
          config, members: profiles, userText, mentionedEmployeeIds, coordination, handoffIds,
          recentTranscript: formatRecentTranscriptForRouter(history),
          round, maxRounds, alreadySpokenIds: attemptedIds, participation, remainingTurns, closing,
          llmRouter,
        });

        if (signal.aborted) break;
        if (plan.directed) intended.clear();
        if (!plan.speakers.length) {
          if (plan.notice) this.updateRunState(activeRun, { notice: plan.notice });
          cursor.exhausted = true;
          break;
        }
        // A continued round asks only members that have not completed it; a task board tracks its own remaining work.
        const unanswered = cursor.plan(plan.speakers);
        const speakers = coordination?.board ? plan.speakers : unanswered;
        if (!speakers.length) {
          if (plan.doneAfterRound && !handoffIds.length) {
            cursor.exhausted = true;
            break;
          }
          continue;
        }
        if (!coordination) {
          const wholeGroup = plan.routeKind === "broadcast" || (config.mode !== "discuss" && plan.routeKind !== "mention");
          for (const id of plan.intendedIds ?? (wholeGroup ? config.memberIds : plan.speakers.map((m) => m.id))) intended.add(id);
        }
        const admitted = speakers.slice(0, remainingTurns);
        const limited = admitted.length < speakers.length ||
          (admitted.length === remainingTurns && !plan.doneAfterRound && round < maxRounds);
        this.updateRunState(activeRun, {
          round, routeKind: plan.routeKind, queuedSpeakerIds: admitted.map((s) => s.id),
          ...(coordination?.board ? { tasks: coordination.board.snapshot() } : {}),
          notice: limited ? "turnLimit" : plan.notice,
        });

        const roundInput = input ??= await prepareGroupInput(host, this.deps.dataDir, session, history,
          params.userMessage, params.prepared, userText, signal);
        const roundReferences = references ??= await groupReferences(host, sessionId, config, userText);
        const check = coordination?.board && (continuous || coordination.board.isGoal) ? await productionOutputCheck(deliveryRoot, coordination.board.snapshot()) : undefined;
        if (signal.aborted) break;
        const cueStart = !!cue && round === 1 && plan.routeKind === "mention" && admitted.length === 1 && admitted[0].id === cue.owner;
        const namedStart = namedTask && round === 1 && plan.routeKind === "mention" && admitted.length === 1;
        const pipeline = cueStart || (!coordination && config.mode === "handoff" && plan.routeKind === "handoff");
        const openRelay = pipeline && (!plan.directed || handoffIds.length > 0) && (!continuous || (!awaiting && (!cueStart || !!cue.goal)));
        const allowHandoff = namedStart || openRelay || Boolean(plan.allowHandoff && !limited && round < maxRounds && admitted.length < remainingTurns);
        const blockedIds = [...(openRelay ? [] : attemptedIds), ...admitted.map(m => m.id)];
        const transfer = pipeline && (!continuous || openRelay) ? scopeTransfer(profiles, config, [...attemptedIds, ...admitted.map(m => m.id)],
          userText, round < maxRounds) : undefined;

        const roundSignals = new Map<string, GroupProtocolSignals>();
        const runOne = async (emp: EmployeeProfile): Promise<UiMessage | null> => {
          if (signal.aborted) return null;
          const loaded = membersById.get(emp.id);
          if (!loaded) return null;
          const revision = supervisor.revisionFor(round, emp.id);
          const routeMeta: GroupRouteMeta = {
            kind: plan.routeKind, ...(plan.routeKind === "handoff" ? { brief: !!plan.brief } : {}),
            ...(plan.directed ? { directed: true } : {}),
            ...(plan.reviewerIds?.includes(emp.id) ? { returnReview: true } : openRelay && alreadySpokenIds.includes(emp.id)
              ? revision ? { returnRevision: true } : { returnReview: true } : {}),
            ...relayRoute(round, maxRounds), ...(plan.reason ? { reason: plan.reason } : {}),
          };

          const replace = cueStart && retry ? retry.target : undefined;
          const msg = await runEmployeeTurn(this.deps, {
            host, sessionId, session, config, loaded, historySnapshot: [...history], references: roundReferences, replace, deliveryRoot,
            peerRoster, queryHint: userText, routeMeta, round, maxRounds,
            members: profiles, onScopeMiss: transfer?.onScopeMiss,
            instruction: plan.instructions?.[emp.id] ?? plan.instruction, input: roundInput, revision,
            replyText: coordination?.board?.reviewText(emp.id) ?? plan.replyText,
            allowHandoff,
            protocolTools: { handoff: allowHandoff, askUser: true, taskPlan: Boolean(coordination && !coordination.board && round === 1) },
            onProtocolSignals: (sig) => { roundSignals.set(emp.id, sig); },
            run: { ...this.speakerRun(activeRun, emp.id), spend, overTokenBudget,
              recover: replace || coordination?.board?.isGoal || config.mode !== "handoff" ? undefined : failure => supervisor.interrupt({ round, remainingTurns,
                replies: replies(), interrupted: { owner: emp.id, failure }, tasks: coordination?.board?.snapshot() }),
            },
          });
          if (msg) {
            if (replace) activeRun.keepPartial = true;
            const completed = new Set(activeRun.state.completedSpeakerIds);
            const failed = new Set(activeRun.state.failedSpeakerIds);
            completed.delete(emp.id);
            failed.delete(emp.id);
            (msg.status === "error" ? failed : completed).add(emp.id);
            this.updateRunState(activeRun, { completedSpeakerIds: [...completed], failedSpeakerIds: [...failed] });
            if (msg.status === "complete") cursor.completed(emp.id);
          }
          return msg;
        };

        const roundResults: Array<UiMessage | null> = [];
        const width = plan.parallel ? MAX_GROUP_PARALLEL_SPEAKERS : 1;
        let budgetCut = false;
        for (let i = 0; i < admitted.length && !signal.aborted; i += width) {
          if (stopForTokens()) {
            budgetCut = true;
            break;
          }
          const batch = admitted.slice(i, i + width);
          roundResults.push(...await Promise.all(batch.map(runOne)));
        }

        const outcome = groupRoundOutcome({ config, coordinated: Boolean(coordination), routeKind: plan.routeKind, round,
          maxRounds, results: roundResults, earlier: replies(),
          members: profiles, spokenIds: alreadySpokenIds });
        for (const msg of roundResults) {
          if (msg) {
            history.push(msg);
            producedMessageIds.push(msg.id);
            if (msg.status === "complete" && msg.senderEmployeeId) alreadySpokenIds.push(msg.senderEmployeeId);
          }
        }

        const proto = applyRoundProtocol({
          roundSignals, roundResults, coordination, round, profiles, config, attemptedIds: blockedIds,
          admittedIds: admitted.map(m => m.id), allowHandoff, outcomeAwaiting: outcome.awaiting,
        });
        if (proto.boardCreated && !continuous) this.updateRunState(activeRun, { tasks: proto.boardCreated.tasks, maxRounds: (maxRounds = proto.boardCreated.maxRounds) });
        outcome.awaiting = proto.awaiting;
        const board = coordination?.board && await settleTaskBoard(coordination.board, { results: roundResults,
          awaiting: outcome.awaiting, projectPath: deliveryRoot, intended, check });
        if (board) this.updateRunState(activeRun, { tasks: board.tasks, ...(!continuous ? { maxRounds: (maxRounds = board.maxRounds) } : {}) });
        if (pipeline && !roundResults.some(m => m?.status === "complete") && (signal.aborted || budgetCut)) break;
        const baton = proto.baton ?? (allowHandoff ? employeeHandoff(roundResults, profiles, config, blockedIds, config.mode === "handoff") : undefined);
        const { suggested, local } = splitRelayTargets(baton, attemptedIds);
        const transferResult = pipeline || namedStart ? settleHandoff(intended, transfer?.request, local) : undefined;
        handoffIds = transferResult?.ids ?? local ?? [];
        if (signal.aborted) break;
        if (outcome.awaiting.length) {
          if (proto.pendingAsk) this.waiting.set(sessionId, {
            owner: proto.pendingAsk.employeeId, lastId: history.at(-1)!.id, configKey: resumeConfigKey(config),
          });
          this.updateRunState(activeRun, { notice: "awaitingUser", awaitingSpeakerIds: outcome.awaiting, pendingAsk: proto.pendingAsk });
          cursor.exhausted = true;
          break;
        }
        this.persistRun(activeRun);
        if (coordination?.board?.isGoal && board) {
          if (board.tasks.every(t => t.status !== "pending" && t.status !== "running")) {
            cursor.exhausted = true;
            intended.clear();
            this.updateRunState(activeRun, { notice: coordination.board.hasFinalReview() ? undefined : "runFailed" });
            break;
          }
        } else if (config.mode === "handoff") {
          const summary = continuous && !!coordination && (plan.routeKind === "summary" || !!coordination.board?.hasFinalReview());
          if (continuous && (roundResults.some(m => m?.status === "error") ||
              (summary && board?.tasks.some(t => t.status !== "done" || t.note)))) {
            intended.clear();
            this.updateRunState(activeRun, { notice: "runFailed" });
            break;
          }
          if (summary) { postPlan = true; coordination = null; }
          const reviewable = Boolean((openRelay || (namedStart && suggested) || summary || coordination?.board || (coordination && (plan.brief || continuous))) &&
            (summary || plan.routeKind !== "summary") && (continuous || !cue?.owner || (baton === undefined ? !!cue.goal : baton.length > 0) || supervisor.supervised) &&
            (continuous || !transfer?.request) && !awaiting && !budgetCut && roundResults.some(m => m?.status === "complete"));
          const step = await settle(round, remainingTurns - admitted.length, reviewable, transfer?.request?.targetId ?? suggested, plan.brief);
          if (!current() || step.kind === "pause") break;
          if (step.kind === "end") { cursor.exhausted = true; break; }
          if (step.kind === "board") {
            coordination = step.coordination;
            if (!continuous) maxRounds = step.coordination.board.maxRounds;
            handoffIds = [];
            continue;
          }
          if (step.kind === "assign") { handoffIds = [step.next]; continue; }
        }
        if (transferResult?.unavailable) {
          this.updateRunState(activeRun, { notice: "noTargets" });
          cursor.exhausted = true;
          break;
        }
        if (transferResult && handoffIds.length && admitted.length === remainingTurns) {
          this.updateRunState(activeRun, { notice: "turnLimit" });
          break;
        }
        // A round the budget cut short still has members to ask.
        if (limited || budgetCut) break;
        if (outcome.stalled) {
          // An echoing discussion closes with the leader's summary when a round is left for it.
          this.updateRunState(activeRun, { notice: "repetitive" });
          closing = outcome.summarize;
          if (closing) continue;
          cursor.exhausted = true;
          break;
        }
        if (plan.doneAfterRound && !handoffIds.length) {
          cursor.exhausted = true;
          break;
        }
        if (outcome.needsReply && !roundResults.some((msg) => msg?.status === "complete")) {
          cursor.exhausted = true;
          break;
        }
      }
      const attempted = new Set([...alreadySpokenIds, ...(activeRun.state.failedSpeakerIds ?? [])]);
      const skippedSpeakerIds = [...intended].filter((id) => !config.mutedIds?.includes(id) && !attempted.has(id));
      // Members not reached while one waits for the user are not unserved targets.
      if (!signal.aborted && !supervisor.pendingCueReview && skippedSpeakerIds.length && activeRun.state.notice !== "awaitingUser") {
        this.updateRunState(activeRun, { skippedSpeakerIds, notice: activeRun.state.notice ?? "skippedTargets" });
      }
      const resume = resumeAfterRun({ cursor, maxRounds, stopped: activeRun.stopReason === "stop" && (!retry || !!producedMessageIds.length), aborted: signal.aborted,
        state: activeRun.state, request: activeRun.request, configKey: resumeConfigKey(config),
        progress: { alreadySpokenIds: [...alreadySpokenIds], handoffIds: [...handoffIds], intended: [...intended], closing,
          pendingCueReview: supervisor.pendingCueReview, pendingSuggestion: supervisor.pendingSuggestion,
          supervised: supervisor.supervised, reviewRequired: supervisor.reviewRequired, tools: activeRun.tools, postPlan,
          ...(postPlan ? { tasks: activeRun.state.tasks } : coordination?.board
            ? { tasks: coordination.board.snapshot(), supervisedLeadId: coordination.supervisedLeadId } : {}) } });
      if (resume) {
        activeRun.state = resume.state;
        this.resumes.set(sessionId, resume);
      }
    } catch (error) {
      // Routing, input or lookup failures must end the run visibly, never as an unhandled rejection.
      if (!signal.aborted && !isAbortError(error)) {
        console.warn("Group run failed:", error instanceof Error ? error.message : String(error));
        activeRun.state = retry && !producedMessageIds.length
          ? { ...activeRun.state, failedSpeakerIds: [retry.target.senderEmployeeId!], notice: "regenerateFailed" }
          : { ...activeRun.state, notice: "runFailed" };
      }
    } finally {
      this.finishRun(activeRun, producedMessageIds, retry ? "group-regenerate" : "group-turn-complete");
    }
  }
}
