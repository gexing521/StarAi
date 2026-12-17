import { clampGroupMaxRounds, type GroupChatConfig, type GroupRunState, type UiMessage } from "@pi-desktop/shared";
import type { GroupCoordination } from "./group-coordination.ts";

/**
 * Where a stopped or budget-limited run picks up again. It belongs to one
 * request and one configuration, and lives only in memory: a new message,
 * a regeneration, a changed roster or mode, or a restart discards it.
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
  /** The settled state that offered the continuation, for a renderer that reloads. */
  state: GroupRunState;
};

/** Settings that decide who speaks when. A change makes an old continuation meaningless. */
export function resumeConfigKey(config: GroupChatConfig): string {
  return JSON.stringify([config.mode, config.memberIds, config.mutedIds ?? [], config.leaderId ?? "",
    config.replyPolicy ?? "smart", config.maxRounds ?? null]);
}

/** Rounds a request may use: a coordination schedule, one stage per handoff member, or the configured rounds. */
export function plannedRounds(config: GroupChatConfig, coordination: GroupCoordination | null): number {
  return coordination?.rounds.length ?? (config.mode === "handoff"
    ? Math.max(1, config.memberIds.filter((id) => !config.mutedIds?.includes(id)).length)
    : clampGroupMaxRounds(config.maxRounds));
}

/** The request a group reply answers: the latest user message, never a tool continuation. */
export function latestRequestIndex(messages: readonly UiMessage[]): number {
  return messages.findLastIndex((message) => message.role === "user" && !message.parentToolCallId);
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
