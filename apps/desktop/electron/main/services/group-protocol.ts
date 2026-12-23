import type { GroupProtocolSignals } from "@pi-desktop/agent-runtime";
import type { EmployeeProfile, GroupChatConfig, GroupHandoff, GroupPendingAsk, GroupTask, UiMessage } from "@pi-desktop/shared";
import { GroupTaskBoard } from "./group-task-board.ts";
import { validatePlan } from "./group-plan-validation.ts";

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
  const { tasks: validated } = validatePlan(signal.taskPlan, roster, lead.id);
  if (!validated) return null;
  return { board: new GroupTaskBoard(validated, lead, roster), tasks: validated };
}

// Only a list next to the question can supply quick replies. Do not turn
// headings and nested explanations elsewhere in a report into send actions.
function adjacentChoices(lines: string[], question: number, step: 1 | -1): string[] {
  const choices: string[] = [];
  let indent: number | undefined;
  let marker: string | undefined;
  for (let i = question + step; i >= 0 && i < lines.length; i += step) {
    const line = lines[i];
    if (!line.trim()) continue;
    const match = /^(\s*)([-*•]|(?:\d+|[A-Ha-h])[.)、])\s+(.+)$/.exec(line);
    if (!match) break;
    const depth = match[1].length;
    if (indent !== undefined && depth > indent) continue;
    if (indent !== undefined && depth < indent) return [];
    indent = depth;
    const kind = match[2].replace(/\d+/, "#").replace(/[A-Ha-h]/, "A");
    if (marker && marker !== kind) break;
    marker = kind;
    const label = match[3].trim().replace(/\*\*/g, "");
    if (!label || label.length > 160 || /^@(?:用户|用戶|user)/iu.test(label)) break;
    if (!choices.includes(label)) choices.push(label);
  }
  return (step === 1 ? choices : choices.reverse()).slice(0, 6);
}

function naturalAsk(text: string) {
  const lines = text.trimEnd().split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    const stripped = line.replace(/^@(?:用户|用戶|user)\s*[:：,，]?\s*/iu, "").trim();
    if (!stripped || (line === stripped && !/[?？]$/.test(stripped))) continue;
    const after = adjacentChoices(lines, i, 1);
    return { question: stripped.slice(0, 400), options: after.length >= 2 ? after : adjacentChoices(lines, i, -1) };
  }
  return { question: (lines.at(-1) ?? "").trim().slice(0, 400), options: [] };
}

/** Build a structured interactive prompt card payload when an employee awaits user input. */
export function resolveGroupPendingAsk(params: {
  awaiting: readonly string[];
  roundSignals: ReadonlyMap<string, GroupProtocolSignals>;
  roundResults?: ReadonlyArray<UiMessage | null>;
  profiles: readonly EmployeeProfile[];
  config: GroupChatConfig;
}): GroupPendingAsk | undefined {
  const { awaiting, roundSignals, roundResults = [], profiles, config } = params;
  for (const senderId of awaiting) {
    const sender = profiles.find(m => m.id === senderId);
    const employeeName = sender?.displayName ?? senderId;
    const signal = roundSignals.get(senderId)?.askUser;
    if (signal?.question?.trim()) {
      const target = signal.proposedTargetId ? exactMember(signal.proposedTargetId, profiles, config) : undefined;
      const validTarget = target && target.id !== senderId ? target : undefined;
      return {
        employeeId: senderId,
        employeeName,
        question: signal.question.trim().slice(0, 600),
        ...(signal.options?.length ? { options: signal.options.slice(0, 8) } : {}),
        ...(validTarget ? { proposedTargetId: validTarget.id, proposedTargetName: validTarget.displayName } : {}),
      };
    }
    const msg = roundResults.find(m => m && m.senderEmployeeId === senderId && m.status === "complete");
    if (msg?.content?.trim()) {
      const { question, options } = naturalAsk(msg.content);
      const targetId = msg.routeMeta?.proposedHandoff?.targetId;
      const target = targetId ? exactMember(targetId, profiles, config) : undefined;
      const validTarget = target && target.id !== senderId ? target : undefined;
      if (question) {
        return {
          employeeId: senderId,
          employeeName,
          question,
          ...(options.length >= 2 ? { options } : {}),
          ...(validTarget ? { proposedTargetId: validTarget.id, proposedTargetName: validTarget.displayName } : {}),
        };
      }
    }
  }
  return undefined;
}

/**
 * Reconcile explicit protocol tool signals emitted during a round before
 * falling back to natural-language tail parsing.
 */
export function applyRoundProtocol(params: {
  roundSignals: ReadonlyMap<string, GroupProtocolSignals>;
  roundResults?: ReadonlyArray<UiMessage | null>;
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
  pendingAsk?: GroupPendingAsk;
  baton?: string[];
} {
  const { roundSignals, roundResults, coordination, round, profiles, config, attemptedIds, admittedIds, allowHandoff } = params;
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
  const pendingAsk = awaiting.length
    ? resolveGroupPendingAsk({ awaiting, roundSignals, roundResults, profiles, config })
    : undefined;
  const baton = allowHandoff
    ? resolveProtocolHandoffs(roundSignals, profiles, config, [...attemptedIds, ...admittedIds])
    : undefined;
  return { boardCreated, awaiting, ...(pendingAsk ? { pendingAsk } : {}), baton };
}
