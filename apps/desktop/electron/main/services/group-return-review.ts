import type { EmployeeProfile, UiMessage } from "@pi-desktop/shared";
import type { RelayCue } from "./group-relay-cue.ts";
import { GROUP_REPETITION_SIMILARITY, replySimilarity } from "./group-repetition.ts";
import { jobAllowsTool, taskFitsJob } from "./employee-scope.ts";

export type RelayRevision = { path: string; change: string };

/** A correction is data, never a permission grant. Match both user intent
 * and a specific in-scope project file already reported by this worker. */
export function validateRevision(value: unknown, member: EmployeeProfile, goal: string, replies: readonly UiMessage[]): RelayRevision | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => k !== "path" && k !== "change")) return;
  const { path, change } = value as Record<string, unknown>;
  if (typeof path !== "string" || !path || path.length > 240 || path !== path.trim() || /[\\:`\u0000-\u001f]/u.test(path) ||
      path.split("/").some(p => !p || p.startsWith(".") || p.trim() !== p) ||
      typeof change !== "string" || change.trim().length < 6 || change.length > 200 || /[`\u0000-\u001f]/u.test(change)) return;
  if (!/(?:修[改复復订訂正补補]|更正|更新|制作|实现|编辑|編輯|製作|\b(?:edit|revise|fix|correct|update|implement|build|produce)\b)/iu.test(goal) ||
      /(?:只读|唯读|只讀|不(?:要|用|许|得)|禁止|仅(?:检查|核对|审查)|\b(?:read.only|review only|do not|don['’]t|never)\b)/iu.test(goal)) return;
  if (!jobAllowsTool(member, "revision", "Edit", { path }) || !taskFitsJob(member, change, [path])) return;
  if (!replies.some(m => m.status === "complete" && m.senderEmployeeId === member.id && !m.routeMeta?.brief &&
      !m.routeMeta?.returnReview && m.routeMeta?.kind !== "summary" && m.content.includes(path))) return;
  return { path, change: change.trim() };
}

/** Standard mode spends one return per contributor. Continuous mode still
 * requires a different reporter, successful delivery and a live grant. */
export function returnReviewers(replies: readonly UiMessage[], roster: readonly EmployeeProfile[], continuous = false): string[] {
  const latest = replies.at(-1)?.senderEmployeeId;
  return roster.flatMap(({ id }) => {
    if (id === latest) return [];
    const previous = replies.filter(m => m.senderEmployeeId === id);
    if (continuous) return previous.length && previous.every(m => m.status === "complete") ? [id] : [];
    return previous.length === 1 && previous[0].status === "complete" && !previous[0].routeMeta?.returnReview ? [id] : [];
  });
}

/** A single repeated confirmation is normal. Two consecutive returns that
 * merely echo the same contributors' earlier reports are not progress. */
export function relayStalled(replies: readonly UiMessage[]) {
  if (replies.length < 4) return false;
  return replies.slice(-2).every((row, i) => {
    if (row.status !== "complete" || !row.senderEmployeeId || row.routeMeta?.kind === "summary") return false;
    const before = replies.slice(0, replies.length - 2 + i).findLast(m => m.senderEmployeeId === row.senderEmployeeId);
    return before?.status === "complete" && (!row.content.trim() ||
      replySimilarity(before.content.slice(-4000), row.content.slice(-4000)) >= GROUP_REPETITION_SIMILARITY);
  });
}

/** Keep unlimited horizons out of transcripts, stream events and persistence. */
export function relayRoute(round: number, maxRounds: number) {
  return Number.isFinite(maxRounds) ? { round, maxRounds } : { round, continuousHandoff: true };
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
