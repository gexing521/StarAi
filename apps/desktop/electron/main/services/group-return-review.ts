import type { EmployeeProfile, UiMessage } from "@pi-desktop/shared";
import type { RelayCue } from "./group-relay-cue.ts";

/** Only successful prior contributors can review a new peer delivery. The
 * persisted stage marker keeps a reviewer spent across pauses and restarts. */
export function returnReviewers(replies: readonly UiMessage[], roster: readonly EmployeeProfile[]): string[] {
  const latest = replies.at(-1)?.senderEmployeeId;
  return roster.flatMap(({ id }) => {
    if (id === latest) return [];
    const previous = replies.filter(m => m.senderEmployeeId === id);
    return previous.length === 1 && previous[0].status === "complete" && !previous[0].routeMeta?.returnReview ? [id] : [];
  });
}

/** Only the old pass explicitly reopened by the user counts as live history.
 * Earlier manual nudges are evidence, not attempts in this run. */
export function relayHistory(cue: RelayCue | undefined, history: readonly UiMessage[], request: UiMessage) {
  const prior = cue?.chain ?? (cue?.review ? [cue.review] : []);
  const start = history.indexOf(request) + 1;
  return {
    priorOwners: prior.flatMap(m => m.senderEmployeeId ? [m.senderEmployeeId] : []),
    firstRound: prior.length + 1,
    replies: () => [...prior, ...history.slice(start)],
  };
}

/** Suggestions for a previous speaker can go to the supervisor but must
 * never reach the fresh-only local dispatcher, even if supervision fails. */
export function splitRelayTargets(targets: string[] | undefined, attempted: readonly string[]) {
  return { suggested: targets?.[0], local: targets?.filter(id => !attempted.includes(id)) };
}
