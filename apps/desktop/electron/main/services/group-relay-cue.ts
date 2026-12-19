import {
  hasGroupBroadcastMention, resolveGroupMentions, type EmployeeProfile, type GroupChatConfig, type SessionDetail, type UiMessage,
} from "@pi-desktop/shared";
import { groupParticipationHistory, type GroupParticipationHistory } from "./group-discussion.ts";
import { groupRoutingText } from "./group-prompt.ts";

/** A cue names the first worker, not an exclusive audience. A concrete task,
 * broadcast, unresolved name or outstanding decision must remain targeted. */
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

export type RelayCue = { owner: string; goal?: string; prior: UiMessage[]; review?: UiMessage };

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

/** Only the immediately preceding task and its chain of manual nudges supply
 * evidence. Old replies are context, not attempts, approvals or replayable work. */
export function relayCue(config: GroupChatConfig, members: readonly EmployeeProfile[], request: UiMessage,
  mentioned: readonly string[], participation: GroupParticipationHistory, history: readonly UiMessage[]): RelayCue | undefined {
  if (config.mode !== "handoff" || config.replyPolicy === "mentions" || participation.awaiting?.length || request.attachments?.length) return;
  const start = history.lastIndexOf(request);
  if (requestsRelayReview(config, request, mentioned)) {
    const review = history[start - 1], previous = history[start - 2];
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
  const prior: UiMessage[] = [];
  for (let i = start - 1; i >= Math.max(0, start - 24); i--) {
    const row = history[i];
    if (row.parentToolCallId) continue;
    if (row.role === "user") {
      const text = groupRoutingText(row);
      if (!row.attachments?.length && cueOwner(text, members)) continue;
      return { owner, goal: text, prior };
    }
    if (row.role === "assistant" && row.status === "complete" && row.senderEmployeeId && prior.length < 4) prior.unshift(row);
  }
  return { owner, prior };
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
