import {
  DEFAULT_GROUP_MAX_TURNS, clampGroupMaxRounds, handoffRoundLimit, usesContinuousHandoff,
  type EmployeeProfile, type GroupChatConfig, type GroupRunState, type GroupTask, type UiMessage,
} from "@pi-desktop/shared";
import { planCoordination, type GroupCoordination } from "./group-coordination.ts";
import { groupRoutingText } from "./group-prompt.ts";
import { matchesRelayTail } from "./group-relay-cue.ts";
import { supervisedBoard } from "./group-supervision.ts";
import type { GroupToolRun } from "./group-tools.ts";

/** Isolated rewrites have a single turn. Live runs and explicit continuations start with fresh budgets. */
export function initialRunState(sessionId: string, config: GroupChatConfig | undefined, maxRounds: number, round = 1): GroupRunState {
  return {
    sessionId, running: true, activeSpeakerIds: [], queuedSpeakerIds: [], completedSpeakerIds: [], failedSpeakerIds: [],
    turnsStarted: 0, round,
    ...(Number.isFinite(maxRounds) ? { maxTurns: config ? config.maxTurns ?? DEFAULT_GROUP_MAX_TURNS : 1, maxRounds }
      : { continuousHandoff: true, maxRounds: 0 }),
    ...(config?.maxRunTokens ? { tokensUsed: 0, maxRunTokens: config.maxRunTokens } : {}),
  };
}

/**
 * The v36 ledger binds a continuation to its own request and routing
 * configuration. Hydration restores an offer, never an automatic restart.
 */
export type GroupResume = {
  requestId: string;
  configKey: string;
  mentionedEmployeeIds: readonly string[];
  /** The round to plan next; members that completed it already are not asked again. */
  round: number;
  spokenInRound: string[];
  alreadySpokenIds: string[];
  handoffIds: string[];
  intended: string[];
  /** The supervisor accepted an assignment for this request before the pause. */
  supervised?: boolean;
  /** The original coordinator already summarized a settled plan. Do not recreate it. */
  postPlan?: boolean;
  /** Recheck only the exact delivery at the tail of this relay. */
  pendingCueReview?: string;
  /** Never dispatch a local fallback after an unsupported wait, even in standard mode. */
  reviewRequired?: boolean;
  /** In-memory binding for a legacy wait. Consumed only by explicit Continue. */
  waitReviewKey?: string;
  /** Evidence for the pending review only, never a dispatch instruction. */
  pendingSuggestion?: string;
  /** Preserve receipts and effect guards across a pause, not the previous turn or token budget. */
  tools?: GroupToolRun;
  /** The discussion stalled and the next round is the leader's closing summary. */
  closing?: boolean;
  /** The coordinator's task board as it stood, so a continuation runs only unfinished tasks. */
  tasks?: GroupTask[];
  /** An ordinary handoff promoted to a dependency board, not a user-named coordination. */
  supervisedLeadId?: string;
  /** The settled state that offered the continuation, for a renderer that reloads. */
  state: GroupRunState;
};

/** Changing speaker budgets or the handoff policy does not withdraw a paused pass. */
export function resumeConfigKey(config: GroupChatConfig): string {
  return JSON.stringify([config.mode, config.memberIds, config.mutedIds ?? [], config.leaderId ?? "",
    config.replyPolicy ?? "smart", config.maxRounds ?? null]);
}

/**
 * Infinity is local to the scheduler. Never serialize it in the ledger or
 * route metadata. Standard boards and relays retain their own horizons.
 */
export function plannedRounds(
  config: GroupChatConfig, coordination: GroupCoordination | null, members: readonly EmployeeProfile[],
): number {
  if (usesContinuousHandoff(config)) return Infinity;
  return coordination ? coordination.board?.maxRounds ?? coordination.rounds.length : (config.mode === "handoff"
    ? handoffRoundLimit(members.filter(m => m.enabled !== false && !config.mutedIds?.includes(m.id)).length)
    : clampGroupMaxRounds(config.maxRounds));
}

/** The request a group reply answers: the latest user message, never a tool continuation. */
export function latestRequestIndex(messages: readonly UiMessage[]): number {
  return messages.findLastIndex((message) => message.role === "user" && !message.parentToolCallId);
}

/** Resolve the original schedule only after binding the current request, roster and tail.
 * A post-plan checkpoint is a review of delivered work, not a new task plan. */
export function resumeSchedule(config: GroupChatConfig, profiles: EmployeeProfile[], resume: GroupResume, messages: UiMessage[]) {
  const requestIndex = latestRequestIndex(messages);
  const request = messages[requestIndex];
  if (!request || request.id !== resume.requestId || resumeConfigKey(config) !== resume.configKey || !profiles.length ||
      (resume.pendingCueReview && !matchesRelayTail(messages, request, resume.pendingCueReview))) return;
  const userText = groupRoutingText(request);
  const coordination = resume.postPlan ? null : resume.supervisedLeadId && resume.tasks
    ? supervisedBoard(profiles.filter(m => m.enabled !== false && !config.mutedIds?.includes(m.id)), resume.supervisedLeadId, resume.tasks)
    : planCoordination({ config, members: profiles, userText, mentionedEmployeeIds: resume.mentionedEmployeeIds, tasks: resume.tasks });
  const maxRounds = plannedRounds(config, coordination, profiles);
  if (resume.round > maxRounds + Number(!!resume.pendingCueReview) || (resume.tasks && !resume.postPlan && !coordination?.board)) return;
  return { request, requestIndex, userText, coordination, maxRounds };
}

/**
 * Track how far one run of a request got: the round being planned, who it
 * planned (null until planned) and who completed it. A failed or stopped
 * reply does not complete a round, so a continuation asks that member again.
 */
export class GroupResumeCursor {
  private round: number;
  private planned: string[] | null = null;
  private spoken: string[];
  /** The request needs nobody else: its plan finished, or it cannot proceed. */
  exhausted = false;

  constructor(resume?: Pick<GroupResume, "round" | "spokenInRound">) {
    this.round = resume?.round ?? 1;
    this.spoken = [...(resume?.spokenInRound ?? [])];
  }

  get firstRound(): number {
    return this.round;
  }

  enter(round: number): void {
    if (round === this.round) return;
    this.round = round;
    this.planned = null;
    this.spoken = [];
  }

  /** Record this round's plan and return only the members that still have to answer it. */
  plan<T extends { id: string }>(speakers: readonly T[]): T[] {
    this.planned = speakers.map((speaker) => speaker.id);
    return speakers.filter((speaker) => !this.spoken.includes(speaker.id));
  }

  completed(id: string): void {
    this.spoken.push(id);
  }

  /** Where a continuation starts, or null when nothing the request planned remains. */
  next(maxRounds: number): Pick<GroupResume, "round" | "spokenInRound"> | null {
    if (this.exhausted) return null;
    const done = this.planned !== null && this.planned.every((id) => this.spoken.includes(id));
    const round = done ? this.round + 1 : this.round;
    return round <= maxRounds ? { round, spokenInRound: done ? [] : [...new Set(this.spoken)] } : null;
  }
}

/**
 * Continue a stopped or budget-limited run, or retry a missing supervisor
 * decision on its bound delivery. Never manufacture a new worker request.
 */
export function resumeAfterRun(params: {
  cursor: GroupResumeCursor;
  maxRounds: number;
  stopped: boolean;
  aborted: boolean;
  state: GroupRunState;
  request?: { id: string; mentionedEmployeeIds: readonly string[]; configKey: string };
  configKey: string;
  progress: Pick<GroupResume, "alreadySpokenIds" | "handoffIds" | "intended" | "closing" | "tasks" | "supervisedLeadId" | "pendingCueReview" | "pendingSuggestion" | "reviewRequired" | "supervised" | "postPlan" | "tools">;
}): GroupResume | null {
  const { request, state } = params;
  // After the last possible review a decision alone may still be pending.
  const next = params.cursor.next(params.maxRounds + Number(!!params.progress.pendingCueReview));
  const cutShort = params.stopped || (!params.aborted && (state.notice === "turnLimit" || state.notice === "tokenLimit" ||
    ((state.notice === "reviewPending" || state.notice === "handoffStalled") && !!params.progress.pendingCueReview)));
  if (!request || !cutShort || !next || request.configKey !== params.configKey) return null;
  return {
    ...next,
    requestId: request.id,
    configKey: request.configKey,
    mentionedEmployeeIds: request.mentionedEmployeeIds,
    ...params.progress,
    state: { ...state, resumable: true, running: false, activeSpeakerIds: [], queuedSpeakerIds: [] },
  };
}
