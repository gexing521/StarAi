import { catalogs } from "@pi-desktop/i18n";
import {
  groupMentionHandle, toolsForEmployeePermissionPreset, type EmployeeProfile, type GroupChatConfig, type GroupHandoff,
} from "@pi-desktop/shared";
import { employeeScope, requestedDiscipline } from "./employee-scope.ts";
import type { GroupParticipationHistory } from "./group-discussion.ts";
import type { GroupRoundPlan, LightweightRouterFn } from "./group-router.ts";

const approval = /^(?:[开開]始吧?|可以|好[的啊]?|[继繼][续續]吧?|就[这這][样樣]做|同意|[确確][认認]|行|ok(?:ay)?|yes|go ahead|proceed|continue)[。.!！]*$/iu;

/** A directed handoff has one owner, even if it starts at round one or at the head of the roster. */
function owned(member: EmployeeProfile | undefined, instruction: string, brief = false): GroupRoundPlan {
  return {
    routeKind: "handoff", parallel: false, doneAfterRound: true, directed: true, brief, instruction,
    speakers: member ? [member] : [], intendedIds: member ? [member.id] : [],
    ...(!member ? { notice: "noTargets" as const } : {}),
  };
}

/** Explicit user addresses and coordinator plans have already been handled. */
export function directedHandoff(
  members: EmployeeProfile[], userText: string, participation: GroupParticipationHistory,
  round: number, handoffIds?: readonly string[],
): GroupRoundPlan | undefined {
  if (handoffIds?.length) {
    return owned(members.find(m => m.id === handoffIds[0]),
      "Take over the requested part within your role. Check prior results before acting. Do not repeat work.");
  }
  if (round !== 1) return;
  const pending = participation.pending;
  if (pending?.handoff) {
    if (!approval.test(userText.trim())) {
      return owned(members.find(m => m.id === pending.askerId),
        "The user has not approved the transfer. Respond to their latest message only. Do not start or delegate the proposed work.", true);
    }
    const target = pending.handoff.targetId;
    return owned(members.find(m => m.id === target && m.id !== pending.askerId),
      "The user confirmed the proposed handoff to you. Use the agreed brief and original constraints. Complete only your part, verify results and do not ask for the same confirmation again. This is not tool or payment approval.");
  }
  if (pending?.directed) {
    return owned(members.find(m => m.id === pending.askerId), "The user answered your question. Continue only your assigned work.");
  }
  if (participation.awaiting?.length) return;
  // Keep multi-stage work on the pipeline. A single, clear production task needs no brief or review.
  const required = requestedDiscipline(userText);
  if (!required || /[，,；;。\n].+|然后|再由|并且|并请|\b(?:then|and)\b/iu.test(userText)) return;
  const specialist = members.find(m => employeeScope(m)[required]);
  if (specialist) return owned(specialist, "Handle this request directly within your professional scope and verify the result.");
}

/** Ask the optional fast supervisor only between completed, untargeted stages. */
export async function nextHandoff(input: {
  ordered: EmployeeProfile[]; askers: EmployeeProfile[]; participation: GroupParticipationHistory;
  userText: string; recentTranscript: string; alreadySpokenIds: readonly string[]; remainingTurns: number;
  round: number; maxRounds: number; topic?: string; llmRouter?: LightweightRouterFn; lastCompleted?: boolean;
}): Promise<GroupRoundPlan> {
  const { ordered, askers, round, alreadySpokenIds, llmRouter } = input;
  const start = Math.max(0, ordered.findIndex(m => m.id === askers[0]?.id));
  const pipeline = ordered.slice(start);
  // A failed stage also consumed a turn. Do not pick it again as a fresh candidate.
  const candidates = pipeline.filter(m => !alreadySpokenIds.includes(m.id));
  const stage = start + round - 1;
  let next = candidates[0];
  let reason: string | undefined;
  if (round > 1 && llmRouter && !askers.length && input.lastCompleted && candidates.length) {
    const decision = await llmRouter({ userText: input.userText, recentTranscript: input.recentTranscript,
      activeMembers: candidates, alreadySpokenIds, recentSpeakerIds: input.participation.recent,
      remainingTurns: input.remainingTurns, round, maxRounds: input.maxRounds, topic: input.topic }).catch(() => null);
    if (decision && !decision.summarize && !decision.nextSpeakers.length && decision.done && round > 2) {
      return { speakers: [], routeKind: "handoff", parallel: false, doneAfterRound: true, directed: true };
    }
    const pick = decision?.nextSpeakers.length === 1 && !decision.summarize
      ? candidates.find(m => m.id === decision.nextSpeakers[0]) : undefined;
    if (pick && decision) {
      reason = decision.reason;
      if (decision.done) return { ...owned(pick, "Complete the outstanding work in your role. Verify results before reporting."), reason };
      next = pick;
    }
  }
  const instruction = round > 1 ? "Build on the previous contributions from your professional perspective without repeating them."
    : askers.length ? "The user answered your question. Continue from their answer without repeating it."
      : "Break down the goal and provide a structured starting point for your peers.";
  return { speakers: next ? [next] : [], routeKind: "handoff", parallel: false, instruction, reason,
    doneAfterRound: stage + 1 >= ordered.length, brief: stage === 0 && ordered.length > 1,
    ...(start ? { intendedIds: pipeline.map(m => m.id) } : {}) };
}

/** The policy boundary passes only a discipline. A worker must independently request its own tools. */
export function scopeTransfer(members: readonly EmployeeProfile[], config: GroupChatConfig, spoken: readonly string[],
  userText: string, canTransfer: boolean) {
  let request: GroupHandoff | undefined;
  return {
    get request() { return request; },
    onScopeMiss(discipline: "code" | "writing", tool: string) {
      const copy = catalogs[/\p{Script=Han}/u.test(userText) ? "zh-CN" : "en"].groupChat;
      const next = canTransfer && members.find(m => m.enabled !== false && !config.mutedIds?.includes(m.id) &&
        !spoken.includes(m.id) && employeeScope(m)[discipline] && toolsForEmployeePermissionPreset(m.permissionPreset).includes(tool) &&
        (m.tools.includes(tool) || m.tools.includes("inherit")));
      request = next ? { targetId: next.id } : {};
      if (!next) return discipline === "code" ? copy.scopeCode : copy.scopeStory;
      return copy.scopeNext.replace("{{name}}", () => groupMentionHandle(next, members));
    },
  };
}

/** A deliberate transfer replaces speculative roster recipients, including at a budget cut. */
export function settleHandoff(
  intended: Set<string>, policy: GroupHandoff | undefined, baton: string[] | undefined,
) {
  const targets = policy ? (policy.targetId ? [policy.targetId] : []) : baton;
  if (targets) {
    intended.clear();
    for (const id of targets) intended.add(id);
  }
  return { ids: targets ?? [], unavailable: targets?.length === 0 };
}
