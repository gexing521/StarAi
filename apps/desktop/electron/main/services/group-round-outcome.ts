import {
  asksGroupUser, type EmployeeProfile, type GroupChatConfig, type GroupRouteKind, type UiMessage,
} from "@pi-desktop/shared";
import { repeatsEarlierReply } from "./group-repetition.ts";

export type GroupRoundOutcome = {
  /** Members whose reply ended by asking the user: nobody else starts until the user answers. */
  awaiting: string[];
  /** A later free-discussion round only restated replies this request already heard. */
  stalled: boolean;
  /** A stalled discussion still has room for the leader's closing summary. */
  summarize: boolean;
  /** Without a successful reply in this round, later rounds have nothing to build on. */
  needsReply: boolean;
};

const complete = (message: UiMessage | null | undefined): message is UiMessage =>
  message?.role === "assistant" && message.status === "complete" && Boolean(message.senderEmployeeId);

/** What the settled replies of one round decide about the next round. */
export function groupRoundOutcome(params: {
  config: GroupChatConfig;
  coordinated: boolean;
  routeKind: GroupRouteKind;
  round: number;
  maxRounds: number;
  results: readonly (UiMessage | null)[];
  /** Replies to this request before this round. */
  earlier: readonly UiMessage[];
  members: readonly EmployeeProfile[];
  /** Members that completed a reply to this request before this round. */
  spokenIds: readonly string[];
}): GroupRoundOutcome {
  const { config, coordinated, routeKind, round, maxRounds, results, earlier, members } = params;
  const replies = results.filter(complete);
  const awaiting = [...new Set(replies.filter((reply) => asksGroupUser(reply.content, members))
    .map((reply) => reply.senderEmployeeId!))];
  const discussion = !coordinated && config.mode === "discuss";
  const stalled = discussion && round > 1 && routeKind !== "summary" && repeatsEarlierReply(results, earlier);
  const speakers = new Set([...params.spokenIds, ...replies.map((reply) => reply.senderEmployeeId!)]);
  return {
    awaiting,
    stalled,
    summarize: stalled && round < maxRounds && speakers.size >= 2,
    // A crew needs its brief; a synthesis, review or decision needs a proposal.
    needsReply: discussion || ((coordinated || config.mode === "parallel" || config.mode === "debate") && round === 1),
  };
}
