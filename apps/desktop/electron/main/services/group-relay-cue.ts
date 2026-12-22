import {
  hasGroupBroadcastMention, resolveGroupMentions, type EmployeeProfile, type GroupChatConfig, type SessionDetail, type UiMessage,
} from "@pi-desktop/shared";
import { restrictsDispatch } from "./group-coordination.ts";
import { groupParticipationHistory, type GroupParticipationHistory } from "./group-discussion.ts";
import { groupRoutingText } from "./group-prompt.ts";
import { employeeHandoff } from "./group-router.ts";

/** Only a bare cue can borrow a prior goal or reopen a failed continuation. */
function cueOwner(text: string, members: readonly EmployeeProfile[]) {
  const value = text.trim();
  if (!value.startsWith("@") || hasGroupBroadcastMention(value)) return;
  const { ids, unresolved } = resolveGroupMentions(value, members);
  if (unresolved || ids.length !== 1) return;
  const owner = members.find(m => m.id === ids[0]);
  if (!owner) return;
  const cue = /^(?:[继繼][续續]|接棒|接力|接手|continue|take over)[。.!！]?$/iu;
  for (const alias of [owner.displayName, owner.name, owner.id, `{${owner.id}}`]) {
    if (!alias || value.slice(1, alias.length + 1).toLowerCase() !== alias.toLowerCase()) continue;
    const rest = value.slice(alias.length + 1);
    if (!rest || (/^[\s,，:：]/u.test(rest) && cue.test(rest.replace(/^[\s,，:：]+/u, "")))) return owner.id;
  }
}

/** A new named task owns its own goal. Permit an explicit handoff, not a
 * roster pass, an implicit approval or a replay of an older request. */
export function isNamedHandoffTask(config: GroupChatConfig, members: readonly EmployeeProfile[], text: string,
  mentioned: readonly string[], participation: GroupParticipationHistory): boolean {
  if (config.mode !== "handoff" || config.replyPolicy === "mentions" || participation.pending?.handoff ||
      !text.includes("@") || hasGroupBroadcastMention(text) || restrictsDispatch(text)) return false;
  const { ids, unresolved } = resolveGroupMentions(text, members);
  if (unresolved || ids.length !== 1 || mentioned.some(id => id !== ids[0]) || config.mutedIds?.includes(ids[0])) return false;
  const owner = members.find(m => m.id === ids[0] && m.enabled !== false);
  if (!owner) return false;
  // Resolve the audience above, then disregard repeated handles when testing for task text.
  const aliases = [owner.displayName, owner.name, owner.id, `{${owner.id}}`].filter(Boolean).sort((a, b) => b.length - a.length);
  const task = aliases.reduce((body, alias) => body.replaceAll(`@${alias.toLowerCase()}`, " "), text.toLowerCase())
    .replace(/^[\s,，:：]+|[\s。.!！,，]+$/gu, "");
  return /[\p{L}\p{N}]/u.test(task) && !/^(?:请|請|好[的啊]?|可以|[确確][认認]|[继繼][续續]吧?|接手|接棒|接力|ok(?:ay)?|yes|continue|take over)$/u.test(task);
}

export type RelayCue = {
  owner: string; goal?: string; prior: UiMessage[]; review?: UiMessage;
  /** Only the contiguous old roster belongs to a reopened delivery, not earlier evidence. */
  chain?: UiMessage[]; suggested?: string;
};

/** Explicit user request only. Do not interpret generic approval, an attachment or a mention as a review. */
export function requestsRelayReview(config: GroupChatConfig, request: UiMessage, mentioned: readonly string[]) {
  return config.mode === "handoff" && !request.attachments?.length && !mentioned.length &&
    /^(?:继续接力|繼續接力|resume handoff)[。.!！]?$/iu.test(request.content.trim());
}

/** Normally the bound delivery is the tail. A review command can immediately follow it. */
export function matchesRelayTail(messages: readonly UiMessage[], request: UiMessage, id: string) {
  const tail = messages.at(-1) === request ? messages.at(-2) : messages.at(-1);
  return tail?.role === "assistant" && tail.status === "complete" && tail.id === id;
}

const continuation = /^(?:继续|繼續|continue)[。.!！]?$/iu;

/** Prior results inform the decision, but never authorize a tool or count as new attempts. */
function precedingGoal(history: readonly UiMessage[], start: number, members: readonly EmployeeProfile[]) {
  const prior: UiMessage[] = [];
  for (let i = start - 1; i >= Math.max(0, start - 24); i--) {
    const row = history[i];
    if (row.parentToolCallId) continue;
    if (row.role === "user") {
      const text = groupRoutingText(row);
      if (!row.attachments?.length && (cueOwner(text, members) || continuation.test(text.trim()))) continue;
      return { goal: text, prior };
    }
    if (row.role === "assistant" && row.status === "complete" && row.senderEmployeeId && prior.length < 4) prior.unshift(row);
  }
  return { prior };
}

/** Old builds exhausted the roster without reviewing a return. Only reopen a
 * complete, sequential, untargeted pass with an explicit unresolved return. */
function legacyReturn(config: GroupChatConfig, members: readonly EmployeeProfile[], history: readonly UiMessage[], start: number): RelayCue | undefined {
  const ids = new Set(members.filter(m => m.enabled !== false && !config.mutedIds?.includes(m.id)).map(m => m.id));
  const count = ids.size;
  if (count < 2 || start <= count) return;
  const chain = history.slice(start - count, start);
  const original = history[start - count - 1];
  if (original.role !== "user" || original.parentToolCallId || hasGroupBroadcastMention(original.content)) return;
  const text = groupRoutingText(original);
  const address = resolveGroupMentions(text, members);
  if (address.ids.length || address.unresolved || groupParticipationHistory(history.slice(0, start - count - 1), members).awaiting?.length) return;
  for (const [i, row] of chain.entries()) {
    const meta = row.routeMeta;
    if (row.role !== "assistant" || row.status !== "complete" || row.parentToolCallId || !row.senderEmployeeId || !ids.delete(row.senderEmployeeId) ||
        meta?.kind !== "handoff" || meta.round !== i + 1 || meta.maxRounds !== count || meta.brief !== (i === 0) ||
        meta.returnReview || meta.proposedHandoff || (!i && meta.directed)) return;
  }
  const review = chain[count - 1];
  const owner = review.senderEmployeeId!;
  const suggested = employeeHandoff([review], members, config, [owner], true)?.[0];
  const evidence = continuation.test(text.trim()) ? precedingGoal(history, start - count - 1, members) : { goal: text, prior: [] };
  if (suggested && evidence.goal) return { owner, ...evidence, review, chain, suggested };
}

export function relayCue(config: GroupChatConfig, members: readonly EmployeeProfile[], request: UiMessage,
  mentioned: readonly string[], participation: GroupParticipationHistory, history: readonly UiMessage[]): RelayCue | undefined {
  if (config.mode !== "handoff" || config.replyPolicy === "mentions" || participation.awaiting?.length || request.attachments?.length) return;
  const start = history.lastIndexOf(request);
  const plain = !mentioned.length && continuation.test(request.content.trim());
  if (requestsRelayReview(config, request, mentioned) || plain) {
    const review = history[start - 1], previous = history[start - 2];
    // A resumed plain continuation may already have delivered its own brief.
    // Only a reopened old pass should import a previous chain as live attempts.
    if (review?.routeMeta?.kind === "handoff" && !(plain && history[start + 1]?.routeMeta?.brief)) {
      const reopened = legacyReturn(config, members, history, start);
      if (reopened || !plain) return reopened;
    }
    // A plain continuation keeps the ordinary opening stage but supplies the real goal to its supervisor.
    if (plain) {
      // Failing the legacy roster check does not erase the preceding goal.
      // A fresh pass may use it for context, never as a dispatch or revision grant.
      if (review?.routeMeta?.kind === "handoff" && (review.status !== "complete" || review.role !== "assistant" ||
          review.parentToolCallId || !members.some(m => m.id === review.senderEmployeeId && m.enabled !== false &&
            !config.mutedIds?.includes(m.id)))) return;
      const evidence = precedingGoal(history, start, members);
      if (review?.routeMeta?.kind === "handoff" && evidence.goal) {
        const address = resolveGroupMentions(evidence.goal, members);
        if (address.ids.length || address.unresolved || hasGroupBroadcastMention(evidence.goal)) return;
      }
      return evidence.goal ? { owner: "", ...evidence } : undefined;
    }
    if (!review?.senderEmployeeId || review.role !== "assistant" || review.status !== "complete" || review.parentToolCallId ||
        review.routeMeta?.kind !== "mention" || review.routeMeta.round !== 1 || previous?.role !== "user" ||
        previous.parentToolCallId || previous.attachments?.length || cueOwner(previous.content, members) !== review.senderEmployeeId) return;
    const before = groupParticipationHistory(history.slice(0, start - 2), members);
    const cue = relayCue(config, members, previous, [review.senderEmployeeId], before, history);
    return cue?.goal ? { ...cue, review } : undefined;
  }
  const owner = cueOwner(request.content, members);
  if (!owner || mentioned.some(id => id !== owner) || config.mutedIds?.includes(owner) ||
      !members.some(m => m.id === owner && m.enabled !== false)) return;
  return { owner, ...precedingGoal(history, start, members) };
}

/** A retry must still own the latest request, not just the end of a centered
 * page. Never replay completed work, intervening turns or other recipients. */
export function retryRelayCue(session: SessionDetail, config: GroupChatConfig, members: readonly EmployeeProfile[],
  request: UiMessage, target: UiMessage, history: readonly UiMessage[]) {
  const owner = target.senderEmployeeId;
  if (!owner || target.status !== "error" || target.routeMeta?.kind !== "mention" || target.routeMeta.round !== 1 ||
      session.hasMoreAfter || session.messages.at(-1) !== target || history.at(-1) !== request) return;
  const participation = groupParticipationHistory(history.slice(0, -1), members);
  if (relayCue(config, members, request, [owner], participation, history)?.owner === owner) return participation;
}
