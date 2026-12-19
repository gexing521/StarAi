import { isAbsolute } from "node:path";
import type { GroupProtocolSignals } from "@pi-desktop/agent-runtime";
import type { EmployeeProfile, GroupChatConfig, GroupHandoff, GroupTask } from "@pi-desktop/shared";
import { GroupTaskBoard, validateGroupTasks } from "./group-task-board.ts";

/** Resolve a validated protocol target ID (never ambiguous names or broadcasts). */
function exactMember(
  targetId: string | undefined,
  members: readonly EmployeeProfile[],
  config: GroupChatConfig,
): EmployeeProfile | undefined {
  if (typeof targetId !== "string") return undefined;
  const trimmed = targetId.trim().replace(/^@/, "");
  if (!trimmed) return undefined;
  const direct = members.find(m => m.id === trimmed);
  if (direct && direct.enabled !== false && !config.mutedIds?.includes(direct.id)) return direct;
  const matches = members.filter(m =>
    m.enabled !== false && !config.mutedIds?.includes(m.id) &&
    [m.name, m.displayName, `{${m.id}}`].some(alias => alias?.trim().toLowerCase() === trimmed.toLowerCase()),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/** Extract a validated explicit handoff from structured GroupHandoff tool calls. */
export function resolveProtocolHandoffs(
  signalsByEmployee: ReadonlyMap<string, GroupProtocolSignals>,
  members: readonly EmployeeProfile[],
  config: GroupChatConfig,
  spokenIds: readonly string[],
): string[] | undefined {
  let sawHandoff = false;
  const targets = new Set<string>();
  for (const [senderId, signal] of signalsByEmployee) {
    if (!signal.handoff) continue;
    sawHandoff = true;
    const target = exactMember(signal.handoff.targetId, members, config);
    if (!target || target.id === senderId || spokenIds.includes(target.id)) continue;
    targets.add(target.id);
  }
  return sawHandoff ? [...targets] : undefined;
}

/** Extract explicit user-question pauses emitted via GroupAskUser tool calls. */
export function resolveProtocolAskUsers(
  signalsByEmployee: ReadonlyMap<string, GroupProtocolSignals>,
  members: readonly EmployeeProfile[],
  config: GroupChatConfig,
): { awaiting: string[]; proposedHandoffs: Map<string, GroupHandoff> } {
  const awaiting: string[] = [];
  const proposedHandoffs = new Map<string, GroupHandoff>();
  for (const [senderId, signal] of signalsByEmployee) {
    if (!signal.askUser) continue;
    awaiting.push(senderId);
    if (signal.askUser.proposedTargetId) {
      const target = exactMember(signal.askUser.proposedTargetId, members, config);
      proposedHandoffs.set(senderId, target && target.id !== senderId ? { targetId: target.id } : {});
    }
  }
  return { awaiting: [...new Set(awaiting)], proposedHandoffs };
}

/** Build a validated task board from a coordinator's GroupTaskPlan tool call. */
export function resolveProtocolTaskBoard(
  signal: GroupProtocolSignals | undefined,
  lead: EmployeeProfile,
  roster: readonly EmployeeProfile[],
): { board: GroupTaskBoard; tasks: GroupTask[] } | null {
  if (!signal?.taskPlan?.length) return null;
  const validated = validateGroupTasks(signal.taskPlan, roster);
  if (!validated || validated.some(task => task.assigneeId === lead.id)) return null;
  const outputs = new Set<string>();
  for (const task of validated) {
    for (const path of task.outputs) {
      if (isAbsolute(path) || /[:`\u0000-\u001f]/u.test(path) || path.split(/[/\\]/u).includes("..") || outputs.has(path)) {
        return null;
      }
      outputs.add(path);
    }
  }
  return { board: new GroupTaskBoard(validated, lead, roster), tasks: validated };
}

/**
 * Reconcile explicit protocol tool signals emitted during a round before
 * falling back to natural-language tail parsing.
 */
export function applyRoundProtocol(params: {
  roundSignals: ReadonlyMap<string, GroupProtocolSignals>;
  coordination: { roster: EmployeeProfile[]; board?: GroupTaskBoard | null } | null;
  round: number;
  profiles: readonly EmployeeProfile[];
  config: GroupChatConfig;
  attemptedIds: readonly string[];
  admittedIds: readonly string[];
  allowHandoff: boolean;
  outcomeAwaiting: string[];
}): {
  boardCreated?: { tasks: GroupTask[]; maxRounds: number };
  awaiting: string[];
  baton?: string[];
} {
  const { roundSignals, coordination, round, profiles, config, attemptedIds, admittedIds, allowHandoff } = params;
  let boardCreated: { tasks: GroupTask[]; maxRounds: number } | undefined;
  if (coordination && !coordination.board && round === 1) {
    const leadId = coordination.roster[0]?.id;
    const leadProfile = leadId ? profiles.find(m => m.id === leadId) : undefined;
    const active = profiles.filter(m => m.enabled !== false && !config.mutedIds?.includes(m.id));
    const structured = leadProfile && resolveProtocolTaskBoard(roundSignals.get(leadProfile.id), leadProfile, active);
    if (structured) {
      coordination.board = structured.board;
      boardCreated = { tasks: structured.tasks, maxRounds: structured.board.maxRounds };
    }
  }
  const ask = resolveProtocolAskUsers(roundSignals, profiles, config);
  const awaiting = ask.awaiting.length
    ? [...new Set([...params.outcomeAwaiting, ...ask.awaiting])]
    : params.outcomeAwaiting;
  const baton = allowHandoff
    ? resolveProtocolHandoffs(roundSignals, profiles, config, [...attemptedIds, ...admittedIds])
    : undefined;
  return { boardCreated, awaiting, baton };
}
