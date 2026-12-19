import { createHash } from "node:crypto";
import {
  groupUserQuestion, hasGroupBroadcastMention, normalizeGroupChatConfig, resolveGroupMentions,
  type EmployeeProfile, type SessionDetail,
} from "@pi-desktop/shared";
import { groupParticipationHistory } from "./group-discussion.ts";
import type { GroupRunLedgerRecord } from "./group-ledger.ts";
import { relayCue, requestsRelayReview } from "./group-relay-cue.ts";
import { latestRequestIndex, resumeConfigKey, type GroupResume } from "./group-resume.ts";
import { employeeHandoff } from "./group-router.ts";
import { GroupToolRun, type GroupToolQueue } from "./group-tools.ts";

// Legacy supervisor waits have an owner but no checkpoint. Only a clearly
// internal transfer is recoverable. Ambiguity must never clear a real gate.
const possibleApproval = /[?？]|[你您]|用[户戶]|授[权權]|批准|同意|付[费費]|[费費]用|扣款|支付|[权權]限|[请請](?:[确確][认認]|提供|上[传傳]|[选選][择擇])|\b(?:you|your|user|approve|approval|permission|payment|confirm|consent|authorize|authorization)\b/iu;

/** Project an offer in memory, not a migration. Recompute it on Continue
 * against the latest ledger, live profiles and unmodified conversation. */
export function legacyWaitReview(row: GroupRunLedgerRecord, session: SessionDetail, members: EmployeeProfile[],
  queue: GroupToolQueue): GroupResume | undefined {
  const { state, waiting, toolState, requestId, configKey } = row;
  if (row.status !== "waiting" || row.resume || !waiting || !requestId || !toolState ||
      session.id !== row.sessionId || session.hasMoreAfter || state.sessionId !== session.id || state.running ||
      state.runId !== row.runId || state.seq !== row.seq || state.notice !== "awaitingUser" || state.routeKind !== "handoff" ||
      state.tasks?.length || state.failedSpeakerIds?.length || state.skippedSpeakerIds?.length || state.resumable ||
      state.awaitingSpeakerIds?.length !== 1 || state.awaitingSpeakerIds[0] !== waiting.owner || waiting.configKey !== configKey) return;
  for (const list of [toolState.receipts, toolState.unsafeToRepeat, toolState.commands, toolState.changes, toolState.paid]) {
    if (!Array.isArray(list) || list.some(item => typeof item !== "string")) return;
  }
  const config = normalizeGroupChatConfig(session.groupConfig);
  if (config.mode !== "handoff" || config.replyPolicy === "mentions" || resumeConfigKey(config) !== configKey ||
      !config.memberIds.every((id, i) => members[i]?.id === id && members[i].enabled !== false)) return;
  const { messages } = session;
  const start = latestRequestIndex(messages);
  const request = messages[start];
  const tail = messages.at(-1);
  if (!request || request.id !== requestId || request.status !== "complete" || !request.content.trim() || request.attachments?.length ||
      requestsRelayReview(config, request, []) || hasGroupBroadcastMention(request.content) ||
      tail?.id !== waiting.lastId || tail.senderEmployeeId !== waiting.owner || possibleApproval.test(tail.content)) return;
  const address = resolveGroupMentions(request.content, members);
  const participation = groupParticipationHistory(messages.slice(0, start), members);
  if (address.ids.length || address.unresolved || participation.awaiting?.length) return;
  const cue = relayCue(config, members, request, [], participation, messages);
  if (cue?.chain || (/^(?:继续|繼續|continue)[。.!！]?$/iu.test(request.content.trim()) && !cue?.goal?.trim())) return;

  // A single sequential, complete pass is reconstructible without inferring
  // missing parallel results, planned tasks, interrupted turns or recipients.
  const replies = messages.slice(start + 1);
  if (!replies.length || replies.length !== state.round || state.turnsStarted !== replies.length) return;
  const alreadySpokenIds: string[] = [];
  for (const [i, reply] of replies.entries()) {
    const { routeMeta: meta, senderEmployeeId: id } = reply;
    if (!id || !config.memberIds.includes(id) || config.mutedIds?.includes(id) || !state.completedSpeakerIds?.includes(id) ||
        reply.role !== "assistant" || reply.status !== "complete" || reply.parentToolCallId || !reply.content.trim() ||
        meta?.kind !== "handoff" || meta.round !== i + 1 || meta.brief !== (i === 0) || (!i && meta.directed) ||
        meta.askedUser || meta.proposedHandoff || meta.returnRevision || groupUserQuestion(reply.content, members, "supervised")) return;
    alreadySpokenIds.push(id);
  }
  const suggested = employeeHandoff([tail], members, config, [waiting.owner], true)?.[0];
  const closing = tail.content.trimEnd().split("\n").at(-1)?.replace(/\*\*|__/gu, "").trim() ?? "";
  const internal = !/^(?:>|`|~)/u.test(closing) && members.some(m => m.id !== waiting.owner && !config.mutedIds?.includes(m.id) &&
    m.displayName && [`已交接${m.displayName}`, `交给${m.displayName}`, `交給${m.displayName}`, `要${m.displayName}定`]
      .some(prefix => closing.startsWith(prefix)));
  if (!suggested && !internal) return;
  const waitReviewKey = createHash("sha256").update(JSON.stringify([row.runId, row.seq, requestId, request.content,
    cue?.goal, members.map(m => [m.id, m.name, m.displayName, m.role]), toolState,
    replies.map(m => [m.id, m.senderEmployeeId, m.content, m.routeMeta])])).digest("hex");
  return {
    requestId, configKey, mentionedEmployeeIds: [], round: state.round + 1, spokenInRound: [], alreadySpokenIds,
    handoffIds: [], intended: [], supervised: true, reviewRequired: true, waitReviewKey,
    pendingCueReview: tail.id, pendingSuggestion: suggested, tools: new GroupToolRun(queue, toolState),
    state: { ...state, notice: "reviewPending", awaitingSpeakerIds: undefined, resumable: true },
  };
}
