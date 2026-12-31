import type { EmployeeAvatarTone } from "./employee-profile.js";

// Wire shapes retained for saved sessions and sender snapshots.
export const SESSION_KINDS = ["direct", "employee", "group"] as const;
export type SessionKind = (typeof SESSION_KINDS)[number];

export const GROUP_COLLABORATION_MODES = [
  "discuss",
  "handoff",
  "parallel",
  "debate",
] as const;
export type GroupCollaborationMode = (typeof GROUP_COLLABORATION_MODES)[number];

export const GROUP_REPLY_POLICIES = ["smart", "everyone", "mentions"] as const;
export type GroupReplyPolicy = (typeof GROUP_REPLY_POLICIES)[number];

export const GROUP_CONTEXT_BUDGETS = [12000, 24000, 48000] as const;

export type GroupChatConfig = {
  contextBudget?: (typeof GROUP_CONTEXT_BUDGETS)[number];
  groupMemory?: string;
  autoMemory?: boolean;
  recallHistory?: boolean;
  ignoredDecisions?: string[];
  /** Local avatar asset filename, never a URL, absolute path or image payload. */
  avatarImage?: string;
  /** Ordered employee IDs in the group. */
  memberIds: string[];
  /** Optional designated leader/host employee ID (defaults to first member). */
  leaderId?: string;
  /** Active collaboration mode controlling auto-routing & multi-speaker order. */
  mode: GroupCollaborationMode;
  /** Employees temporarily muted from auto-routing (explicit @mention still warns/skips). */
  mutedIds?: string[];
  /** Round count includes the initial responses. */
  maxRounds?: number;
  /** Total speaker starts per user message, independent of concurrency. */
  maxTurns?: number;
  /** Saved handoff preference. Inactive outside handoff; token ceilings still apply. */
  continuousHandoff?: boolean;
  /**
   * Provider-reported tokens one user message may spend across all speakers
   * before no further speaker starts. Omitted means no ceiling.
   */
  maxRunTokens?: number;
  /** Applies only to unaddressed messages in free discussion. */
  replyPolicy?: GroupReplyPolicy;
  /** Local files/directories shared across every employee in this group. */
  sharedKnowledgePaths?: string[];
  /** Optional pinned group brief / announcement. */
  topic?: string;
};

export type GroupSenderSnapshot = {
  employeeId: string;
  displayName: string;
  role?: string;
  avatarTone: EmployeeAvatarTone;
  avatarGlyph: string;
  avatarImage?: string;
  modelId?: string;
  providerId?: string;
};

export type GroupKnowledgeCitation = {
  path: string;
  label: string;
  locator?: string;
};

export type GroupRouteKind =
  | "mention"
  | "broadcast"
  | "router"
  | "handoff"
  | "parallel"
  | "debate"
  | "summary"
  | "direct";

export type GroupDeliveryWarning = "imageUnavailable" | "noVision" | "fileUnavailable" | "sessionUnavailable" | "excerptLimited" | "modelFallback";
export type GroupTurnFailure = "empty" | "unavailable" | "rateLimit" | "context" | "failed"
  | "inputLimit" | "toolContext" | "outputLimit" | "toolLimit" | "invalidTool" | "timeout" | "interrupted";

/** Safe, bounded diagnostic details stored alongside a failed group reply (never raw credentials/bodies). */
export type GroupTurnFailureDetail = {
  code?: string;
  providerStatus?: number;
  requestId?: string;
  phase?: "request" | "stream";
  attempts?: number;
};

/** A proposed transfer with no unique recipient must not fall back to the roster. */
export type GroupHandoff = { targetId?: string };

export type GroupRouteMeta = {
  kind: GroupRouteKind;
  /** Scheduler-owned handoff phase. A resumed worker can also be in round one. */
  brief?: boolean;
  /** A previously heard member is returning only to inspect new evidence. */
  returnReview?: boolean;
  /** A new scoped correction, never an automatic replay of an earlier tool call. */
  returnRevision?: boolean;
  continuousHandoff?: boolean;
  /** Bind an approval to the original recipient, not a later reuse of the same name. */
  proposedHandoff?: GroupHandoff;
  /** A settled GroupAskUser call, even when the text has no routing marker. */
  askedUser?: boolean;
  /** A single owner, not a position in a fixed pipeline. */
  directed?: boolean;
  round?: number;
  maxRounds?: number;
  reason?: string;
  warnings?: GroupDeliveryWarning[];
  failure?: GroupTurnFailure;
  failureDetail?: GroupTurnFailureDetail;
  citations?: GroupKnowledgeCitation[];
};

type GroupMentionMember = { id: string; displayName: string; name?: string };

function nextFence(row: string, fence: string): string {
  const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(row);
  if (!marker) return fence;
  if (!fence) return marker[1]!;
  return marker[1]!.startsWith(fence) && !marker[2]!.trim() ? "" : fence;
}

/** Reserved only when the handle does not name a real member. */
export const GROUP_USER_HANDLES = ["用户", "用戶", "user"] as const;

const choiceRow = /^(?:[-+*•]\s+|(?:\d{1,2}|[A-Ha-h])[.、)）:：]\s*|\|.*\|$)/u;

/** Return the prefix range to hide in archived questions. Keep quoted examples intact. */
export function groupUserQuestion(text: string, members: readonly GroupMentionMember[] = []) {
  const lines = text.trimEnd().split("\n");
  let choices = 0;
  let index = lines.length - 1;
  for (; index >= 0; index--) {
    const row = lines[index]!.trim();
    if (!row) continue;
    if (!choiceRow.test(row)) break;
    choices++;
  }
  const line = lines[index]?.trimEnd();
  if (!line || /^(?: {4}|\t)/.test(line)) return;
  const prefix = /^ {0,3}(?:(\*\*|__))?@([^\s,，、:：*_]+)\1(?=$|[\s,，、:：])[,，、:：]?\s*/u.exec(line);
  const handle = GROUP_USER_HANDLES.find(name => name === prefix?.[2]?.toLowerCase());
  if (handle && prefix && !line.slice(prefix[0].length).trim() && !choices) return;
  if (handle && members.some(member => [member.id, member.name, member.displayName]
    .some(alias => alias?.trim().toLowerCase() === handle))) return;
  if (!handle || !prefix) return;
  let fence = "";
  let start = 0;
  for (let i = 0; i < index; i++) {
    const row = lines[i]!;
    start += row.length + 1;
    fence = nextFence(row, fence);
  }
  if (fence) return;
  return { marker: [start, start + prefix[0].length] as const };
}
