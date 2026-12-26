import { normalizeEmployeeAvatarImage, type EmployeeAvatarTone } from "./employee-profile.js";

export const SESSION_KINDS = ["direct", "employee", "group"] as const;
export type SessionKind = (typeof SESSION_KINDS)[number];

export const GROUP_COLLABORATION_MODES = [
  "discuss",
  "handoff",
  "parallel",
  "debate",
] as const;
export type GroupCollaborationMode = (typeof GROUP_COLLABORATION_MODES)[number];

export const DEFAULT_GROUP_MAX_ROUNDS = 4;
export const MIN_GROUP_MAX_ROUNDS = 1;
export const MAX_GROUP_MAX_ROUNDS = 6;
export const MIN_GROUP_MEMBERS = 2;
/** Existing groups may remove members down to 1 so users can freely swap members. */
export const MIN_ACTIVE_GROUP_MEMBERS = 1;
export const MAX_GROUP_MEMBERS = 12;
export const MAX_GROUP_PARALLEL_SPEAKERS = 3;
export const DEFAULT_GROUP_MAX_TURNS = 12;
export const MAX_GROUP_MAX_TURNS = 32;
export const GROUP_REPLY_POLICIES = ["smart", "everyone", "mentions"] as const;
export type GroupReplyPolicy = (typeof GROUP_REPLY_POLICIES)[number];

export const GROUP_CONTEXT_BUDGETS = [12000, 24000, 48000] as const;
/** Selectable per-message token ceilings for a group run; 0 means no ceiling. */
export const GROUP_RUN_TOKEN_BUDGETS = [0, 50_000, 100_000, 200_000, 500_000] as const;
export const GROUP_MEMORY_LIMIT = 4000;

/** Conservative local estimate, not a vendor tokenizer or a billing counter. */
export function groupTextCost(text: string): number {
  let units = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    units += code < 128 ? 1 : code > 0xffff ? 9 : 5;
  }
  return Math.ceil(units / 3);
}

export type GroupDecision = { messageId: string; text: string };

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

/** Live retry status surfaced in GroupRunState so users see recovery progress instead of a silent stall. */
export type GroupRetryState = {
  employeeId: string;
  attempt: number;
  maxAttempts: number;
  code?: string;
  delayMs: number;
};

/** At most one initial turn and one supervised read-only return per member. */
export function handoffRoundLimit(active: number): number {
  return active > 1 ? 2 * active : 1;
}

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

export type GroupPendingAsk = {
  employeeId: string;
  employeeName: string;
  question: string;
  options?: string[];
  proposedTargetId?: string;
  proposedTargetName?: string;
};

export type GroupArtifactKind = "file" | "image" | "video" | "audio";

export type GroupArtifactEntry = {
  path: string;
  kind: GroupArtifactKind;
  employeeId: string;
  employeeName: string;
  toolName: string;
  round: number;
  updatedAt: number;
};

export type GroupActivityEntry = {
  id: string;
  timestamp: number;
  round: number;
  employeeId: string;
  employeeName: string;
  toolName: string;
  summary?: string;
  status: "ok" | "denied" | "failed";
  durationMs?: number;
  paths?: string[];
  errorCode?: string;
};

export type GroupActivitySnapshot = {
  sessionId: string;
  artifacts: GroupArtifactEntry[];
  activity: GroupActivityEntry[];
  /** Relative outputs of the latest fully reviewed goal, including after a reload. */
  approvedOutputs?: string[];
};

export type GroupLearningKind = "skill" | "employee-instruction";
export type GroupLearningAction = "create" | "update";

export type GroupLearningProposal = {
  id: string;
  kind: GroupLearningKind;
  action: GroupLearningAction;
  title: string;
  slug?: string;
  level?: "global" | "project";
  /** Project at preview time; never use this as the launch or filesystem root. */
  sourceProjectPath?: string;
  employeeId?: string;
  employeeName?: string;
  description: string;
  summary: string;
  beforeContent: string;
  afterContent: string;
  bindToEmployeeIds?: string[];
};

export type GroupLearningProposeResult = {
  proposals: GroupLearningProposal[];
  modelId?: string;
  emptyReason?: "insufficient_history" | "no_reusable_patterns";
};

export type GroupLearningApplyResult = {
  ok: true;
  kind: GroupLearningKind;
  targetId: string;
  boundEmployeeIds?: string[];
};

export type GroupRunState = {
  sessionId: string;
  /** Fencing token identifying the active/latest run; used to drop stale events and writes. */
  runId?: string;
  /** Monotonic state sequence within a run (or session), preventing out-of-order UI overwrites. */
  seq?: number;
  updatedAt?: number;
  running: boolean;
  activeSpeakerIds: string[];
  queuedSpeakerIds: string[];
  completedSpeakerIds?: string[];
  failedSpeakerIds?: string[];
  turnsStarted?: number;
  maxTurns?: number;
  /** No per-run speaker or round ceiling. Numeric budget denominators are not displayed. */
  continuousHandoff?: boolean;
  /** Provider-reported tokens spent by this run; present only when a ceiling is set. */
  tokensUsed?: number;
  maxRunTokens?: number;
  /** Safe, non-identifying reason for a pending supervision checkpoint. */
  reviewIssue?: "plan" | "delivery" | "unavailable" | "decision";
  notice?: "noTargets" | "mentionRequired" | "turnLimit" | "tokenLimit" | "allSpoken" | "stopped" | "skippedTargets"
    | "runFailed" | "regenerateFailed" | "repetitive" | "awaitingUser" | "reviewPending" | "handoffStalled" | "interrupted";
  /** Members whose latest reply asked the user something; set with the `awaitingUser` notice. */
  awaitingSpeakerIds?: string[];
  /** Structured question/options/handoff confirmation surfaced as an interactive card above the composer. */
  pendingAsk?: GroupPendingAsk;
  /** Current retry progress for an in-flight speaker, cleared on stream resume or settlement. */
  retrying?: GroupRetryState;
  routeKind?: GroupRouteKind;
  skippedSpeakerIds?: string[];
  /**
   * A stopped, budget-limited, interrupted or review-pending run that can pick up its own request again
   * without a new user message. Only ever set on a settled state.
   */
  resumable?: boolean;
  /** A coordinator's dependency-ordered task board for this request, when it planned one. */
  tasks?: GroupTask[];
  round: number;
  maxRounds: number;
};

/** Tasks one coordinator plan may hold; a longer plan falls back to the fixed crew schedule. */
export const MAX_GROUP_TASKS = 12;
export const MAX_GROUP_GOAL_LENGTH = 3000;
/** The planner has no session yet. It receives only these categories, never source names or bytes. */
export const GROUP_GOAL_INPUT_TYPES = [
  "image", "video", "audio", "pdf", "document", "spreadsheet", "presentation", "text", "archive", "file",
] as const;
export type GroupGoalInputType = (typeof GROUP_GOAL_INPUT_TYPES)[number];

/** Editable proposals contain work only. The host owns status, review and delivery. */
export type GroupGoalPlan = {
  leaderId: string;
  tasks: Array<{ id: string; title: string; assignee: string; dependsOn: string[]; outputs: string[] }>;
};

export function goalMemberIds(plan: GroupGoalPlan): string[] {
  return [...new Set([plan.leaderId, ...plan.tasks.map(task => task.assignee)])];
}
/** Declared outputs per task the coordinator checks before dependents start. */
export const MAX_GROUP_TASK_OUTPUTS = 8;

export type GroupTaskStatus = "pending" | "running" | "done" | "failed" | "blocked";
/**
 * Why a task ended where it did: its reply failed, a declared output was
 * missing, an upstream task failed, its owner asked the user, or its outputs
 * lie outside the project and could not be checked.
 */
export type GroupTaskNote = "failed" | "missingOutput" | "upstream" | "awaitingUser" | "unverified";

export type GroupTask = {
  /** Absent on earlier boards. A review never authorizes production tools. */
  kind?: "work" | "review";
  /** Set by the host for the final, independent goal review, never by a model. */
  goalReview?: true;
  reviewOutcome?: "approved" | "changes_requested" | "blocked";
  id: string;
  title: string;
  assigneeId: string;
  /** Task ids that must be done before this one starts. */
  dependsOn: string[];
  /** Paths the owner must produce, relative to the session's working directory. */
  outputs: string[];
  status: GroupTaskStatus;
  note?: GroupTaskNote;
  missingOutputs?: string[];
};

/** Tool history alone is never a final delivery. Only the host adds a goal review. */
export function approvedGoalOutputs(state?: GroupRunState): string[] {
  const tasks = state?.tasks;
  if (!state || state.running || state.resumable || state.notice || !Array.isArray(tasks) || !tasks.length) return [];
  const review = tasks.at(-1);
  if (!review?.goalReview || review.kind !== "review" || review.reviewOutcome !== "approved" ||
      !Array.isArray(review.dependsOn) || tasks.some(task => task?.status !== "done" || task.note || task.missingOutputs?.length)) return [];
  const work = tasks.slice(0, -1);
  if (work.some(task => task.kind === "review" || task.assigneeId === review.assigneeId ||
      !review.dependsOn.includes(task.id) || !Array.isArray(task.outputs))) return [];
  return [...new Set(work.flatMap(task => task.outputs).filter(path => typeof path === "string" && path.length > 0 &&
    !/[:\u0000-\u001f]/u.test(path) && !path.split(/[/\\]/u).some(segment => !segment || segment === "." || segment === "..")))];
}

export type ProjectedHistoryMessage = {
  role: "user" | "assistant";
  content: string;
  /** Current user body only, excluding labels and neighboring peer turns. */
  inputRange?: { start: number; end: number };
  /** User bodies carrying attachments; offsets exclude neighboring peer quotes. */
  attachmentRanges?: Array<{ start: number; end: number; index: number }>;
};

export type GroupHistoryInputMessage = {
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  attachments?: readonly unknown[];
  senderEmployeeId?: string;
  senderSnapshot?: Pick<GroupSenderSnapshot, "displayName" | "role">;
  status?: "streaming" | "complete" | "error" | "aborted";
};

export function isSessionKind(value: unknown): value is SessionKind {
  return (
    typeof value === "string" &&
    (SESSION_KINDS as readonly string[]).includes(value)
  );
}

export function isGroupCollaborationMode(
  value: unknown,
): value is GroupCollaborationMode {
  return (
    typeof value === "string" &&
    (GROUP_COLLABORATION_MODES as readonly string[]).includes(value)
  );
}

export function clampGroupMaxRounds(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_GROUP_MAX_ROUNDS;
  }
  const rounded = Math.round(value);
  return Math.min(MAX_GROUP_MAX_ROUNDS, Math.max(MIN_GROUP_MAX_ROUNDS, rounded));
}

/** A positive, selectable run token ceiling. */
export function isGroupRunTokenBudget(value: unknown): value is number {
  return typeof value === "number" && value > 0 &&
    (GROUP_RUN_TOKEN_BUDGETS as readonly number[]).includes(value);
}

/** Legacy groups omitted the switch even when using the stock speaker budget.
 * Retain non-default ceilings and fail closed on malformed preferences. */
export function usesContinuousHandoff(config: Partial<GroupChatConfig> | null | undefined): boolean {
  if (config?.mode !== "handoff") return false;
  if (config.continuousHandoff !== undefined) return config.continuousHandoff === true;
  return config.maxTurns === undefined || config.maxTurns === DEFAULT_GROUP_MAX_TURNS;
}

export function normalizeGroupChatConfig(
  raw: Partial<GroupChatConfig> | null | undefined,
): GroupChatConfig {
  const memberIds: string[] = [];
  const seen = new Set<string>();
  for (const id of raw?.memberIds ?? []) {
    const trimmed = typeof id === "string" ? id.trim() : "";
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    memberIds.push(trimmed);
    if (memberIds.length >= MAX_GROUP_MEMBERS) break;
  }

  const leaderId =
    raw?.leaderId && seen.has(raw.leaderId.trim())
      ? raw.leaderId.trim()
      : memberIds[0];

  const mutedIds = Array.from(
    new Set(
      (raw?.mutedIds ?? [])
        .map((id) => (typeof id === "string" ? id.trim() : ""))
        .filter((id) => id && seen.has(id)),
    ),
  );

  const sharedKnowledgePaths = Array.from(
    new Set(
      (raw?.sharedKnowledgePaths ?? [])
        .map((p) => (typeof p === "string" ? p.trim() : ""))
        .filter((p) => p && !p.includes("\0")),
    ),
  ).slice(0, 32);

  const mode = isGroupCollaborationMode(raw?.mode) ? raw.mode : "discuss";
  const avatarImage = normalizeEmployeeAvatarImage(raw?.avatarImage);
  const notes = typeof raw?.groupMemory === "string" ? raw.groupMemory.trim() : "";
  const ignored = Array.isArray(raw?.ignoredDecisions)
    ? raw.ignoredDecisions.filter((id) => typeof id === "string" && id.length <= 128).slice(-64) : [];
  const topic =
    typeof raw?.topic === "string" && raw.topic.trim()
      ? raw.topic.trim().slice(0, 500)
      : undefined;

  return {
    memberIds,
    ...(avatarImage ? { avatarImage } : {}),
    ...(raw?.contextBudget && GROUP_CONTEXT_BUDGETS.includes(raw.contextBudget) ? { contextBudget: raw.contextBudget } : {}),
    ...(notes && notes.length <= 12000 && groupTextCost(notes) <= GROUP_MEMORY_LIMIT ? { groupMemory: notes } : {}),
    ...(raw?.autoMemory === false ? { autoMemory: false } : {}),
    ...(raw?.recallHistory === false ? { recallHistory: false } : {}),
    ...(ignored.length ? { ignoredDecisions: ignored } : {}),
    ...(leaderId ? { leaderId } : {}),
    mode,
    ...(mutedIds.length ? { mutedIds } : {}),
    maxRounds: clampGroupMaxRounds(raw?.maxRounds),
    // Preserve the preference, including false, when switching modes. Only
    // usesContinuousHandoff activates it, never a truthy flag in another mode.
    ...(mode === "handoff" ? { continuousHandoff: usesContinuousHandoff(raw) }
      : raw?.continuousHandoff !== undefined ? { continuousHandoff: raw.continuousHandoff === true } : {}),
    maxTurns: typeof raw?.maxTurns === "number" && Number.isFinite(raw.maxTurns)
      ? Math.max(1, Math.min(MAX_GROUP_MAX_TURNS, Math.round(raw.maxTurns)))
      : DEFAULT_GROUP_MAX_TURNS,
    ...(isGroupRunTokenBudget(raw?.maxRunTokens) ? { maxRunTokens: raw.maxRunTokens } : {}),
    replyPolicy: raw?.replyPolicy === "everyone" || raw?.replyPolicy === "mentions"
      ? raw.replyPolicy : "smart",
    ...(sharedKnowledgePaths.length ? { sharedKnowledgePaths } : {}),
    ...(topic ? { topic } : {}),
  };
}

/**
 * Move one member a step earlier (-1) or later (+1). Order decides handoff
 * stages, crew order and broadcast order. The leader is pinned explicitly, so
 * a group that relied on its first member as the implicit leader keeps it.
 */
export function moveGroupMember(config: GroupChatConfig, id: string, offset: -1 | 1): GroupChatConfig {
  const from = config.memberIds.indexOf(id);
  const to = from + offset;
  if (from < 0 || to < 0 || to >= config.memberIds.length) return config;
  const memberIds = [...config.memberIds];
  [memberIds[from], memberIds[to]] = [memberIds[to]!, memberIds[from]!];
  return { ...config, memberIds, leaderId: config.leaderId ?? config.memberIds[0] };
}

/**
 * Perspective projection for multi-employee group chat:
 * - Replies authored by `targetEmployeeId` stay `assistant`.
 * - User messages and other employees' replies become labeled `user` messages.
 * - Adjacent `user` messages are merged cleanly with blank lines so strict
 *   alternating-role providers (Anthropic, Gemini) accept the transcript.
 */
export function projectGroupHistoryForEmployee(
  messages: readonly GroupHistoryInputMessage[],
  targetEmployeeId: string,
  /** The message object from `messages` whose attachment positions must survive merging. */
  currentInput?: GroupHistoryInputMessage,
): ProjectedHistoryMessage[] {
  const projected: ProjectedHistoryMessage[] = [];

  const pushMessage = (role: "user" | "assistant", text: string) => {
    const prev = projected[projected.length - 1];
    if (prev && prev.role === role) {
      prev.content = `${prev.content}\n\n${text}`;
      return prev;
    }
    const turn: ProjectedHistoryMessage = { role, content: text };
    projected.push(turn);
    return turn;
  };

  for (const [index, msg] of messages.entries()) {
    if (msg.role === "system" || msg.role === "tool") continue;
    if (msg.status && msg.status !== "complete") continue;
    const body = (msg.content ?? "").trim();
    if (!body && !(msg.role === "user" && (msg === currentInput || msg.attachments?.length))) continue;

    if (msg.role === "assistant" && msg.senderEmployeeId === targetEmployeeId) {
      pushMessage("assistant", body);
      continue;
    }

    if (msg.role === "assistant") {
      const name =
        msg.senderSnapshot?.displayName?.trim() ||
        msg.senderEmployeeId ||
        "Assistant";
      const roleSuffix = msg.senderSnapshot?.role?.trim()
        ? ` · ${msg.senderSnapshot.role.trim()}`
        : "";
      pushMessage("user", `[${name}${roleSuffix}]:\n${body}`);
      continue;
    }

    const turn = pushMessage("user", `[用户]:\n${body}`);
    if (msg.attachments?.length) {
      const end = turn.content.length;
      (turn.attachmentRanges ??= []).push({ start: end - body.length, end, index });
    }
    if (msg === currentInput) {
      const end = turn.content.length;
      turn.inputRange = { start: end - body.length, end };
    }
  }

  return projected;
}

type GroupMentionMember = { id: string; displayName: string; name?: string };

/** Keep names readable unless they would select another member or the whole group. */
export function groupMentionHandle(member: GroupMentionMember, roster: readonly GroupMentionMember[]): string {
  const name = member.displayName.trim();
  const ambiguous = roster.some((other) => other.id !== member.id &&
    [other.id, other.name, other.displayName].some((alias) => alias?.trim().toLowerCase() === name.toLowerCase()));
  if (name && !ambiguous && !/[@{}]/.test(name) && !hasGroupBroadcastMention(`@${name}`)) return name;
  return hasGroupBroadcastMention(`@${member.id}`) ? `{${member.id}}` : member.id;
}

function nextFence(row: string, fence: string): string {
  const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(row);
  if (!marker) return fence;
  if (!fence) return marker[1]!;
  return marker[1]!.startsWith(fence) && !marker[2]!.trim() ? "" : fence;
}

/** Restrict mention parsing, never the message delivered to members. */
function mentionText(text: string): string {
  if (!text.includes("@") || !/[`~>]/.test(text)) return text;
  let fence = "";
  return text.split("\n").map(row => {
    const before = fence;
    fence = nextFence(row, fence);
    if (before || fence || /^ {0,3}>/.test(row)) return "";
    return row.replace(/`[^`]*`/g, " ");
  }).join("\n");
}

/** A quoted, indented or fenced example must never become an active final baton. */
export function groupHandoffTail(text: string) {
  const tail = mentionText(text.trimEnd()).split("\n").at(-1) ?? "";
  return /^(?: {4}|\t)/.test(tail) ? "" : tail.trim();
}

/** Track unresolved handles separately so a failed mention never becomes an open question. */
export function resolveGroupMentions(text: string, members: readonly GroupMentionMember[]) {
  text = mentionText(text);
  const aliases = new Map<string, string | null>();
  for (const member of members) {
    for (const label of [member.displayName, member.name]) {
      const key = label?.trim().toLowerCase();
      if (!key) continue;
      const existing = aliases.get(key);
      aliases.set(key, existing === undefined || existing === member.id ? member.id : null);
    }
  }
  // Stable identifiers always win over display aliases, including reserved broadcast names.
  for (const { id } of members) {
    aliases.set(id.toLowerCase(), id);
    aliases.set(`{${id.toLowerCase()}}`, id);
  }
  const candidates = [...aliases.keys()].sort((a, b) => b.length - a.length);
  const ids = new Set<string>();
  let unresolved = false;
  for (let i = text.indexOf("@"); i !== -1; i = text.indexOf("@", i + 1)) {
    if (i > 0 && /[A-Za-z0-9._%+@-]/.test(text[i - 1]!)) continue;
    const rest = text.slice(i + 1);
    const key = candidates.find((alias) => rest.slice(0, alias.length).toLowerCase() === alias &&
      /^(?:$|[\s,，、。!！?？:：;；)）\]】]|\.(?![\w-]))/u.test(rest.slice(alias.length)));
    if (key) {
      const id = aliases.get(key);
      if (id) ids.add(id);
      else unresolved = true;
      i += key.length;
    } else if (/^(?:[\p{L}\p{N}_-]+|\{[\p{L}\p{N}_.-]+\})(?:$|[\s,，、。!！?？:：;；)）\]】]|\.(?![\w-]))/u.test(rest)) {
      // Ignore paths, scoped packages and file references, e.g. @docs/guide.md.
      unresolved = true;
    }
  }
  return { ids: [...ids], unresolved };
}

export function extractGroupMentions(text: string, members: readonly GroupMentionMember[]): string[] {
  return resolveGroupMentions(text, members).ids;
}

/** Only an explicit, standalone handle can override targeted routing. */
export function hasGroupBroadcastMention(text: string): boolean {
  text = mentionText(text);
  return /(?:^|[\s,，、。!！?？:：;；(（])@(?:所有人|全[体體](?:成[员員])?|all|everyone)(?=$|[\s,，、。!！?？:：;；)）]|\.(?![\w-]))/iu.test(text);
}

/** Reserved only when the handle does not name a real member. */
export const GROUP_USER_HANDLES = ["用户", "用戶", "user"] as const;

const choiceRow = /^(?:[-+*•]\s+|(?:\d{1,2}|[A-Ha-h])[.、)）:：]\s*|\|.*\|$)/u;

// Allow a status before a closing decision, but never strip an example, quote or peer address.
function decisionText(line: string) {
  return line.trimStart().replace(/^#{1,6}\s+/, "").replace(/\*\*|__/g, "")
    .replace(/^[\p{L}\p{N} ]{1,60}(?:已[确確][认認](?:完[毕畢])?|已完成|已就[绪緒]|[没沒]有改[动動]任何[内內]容)[，,。—]+\s*/u, "")
    .replace(/^[^@`>：:？?\n]{1,80}——(?=(?:是否)?需要我)/u, "");
}

const namedTransfer = /^(?:(?:是否|要不要|可以|需要我)(?:[现現]在|直接|立即)?(?:[请請让讓]|交[给給]|[转轉]交[给給]|由)\s*@|(?:shall|should|can) (?:I|we) (?:ask |hand (?:this )?(?:over )?to |pass (?:this )?to )@)/iu;
const startQuestion = /^(?:是否)?(?:[现現]在|可以|要不要)?(?:[开開]始|[继繼][续續])(?:[制製]作|[实實][现現]|[开開][发發]|[执執]行|工作)?[吗嗎]?[?？]$/u;

function transferProposal(question: string, lines: string[], index: number, members: readonly GroupMentionMember[]): GroupHandoff | undefined {
  if (!/[?？]$/u.test(question)) return;
  let source = question;
  if (!namedTransfer.test(question)) {
    if (!startQuestion.test(question)) return;
    // Only a nearby explicit assignment can give a generic "start now?" a recipient.
    const before = mentionText(lines.slice(0, index).join("\n")).split("\n").slice(-6);
    const assignments = before.filter(row => /^ {0,3}(?:[-*•] )?(?:交接[对對]象\s*[:：]\s*@|@[^@]{1,120}?\s+[请請])/u.test(row.replace(/\*\*/g, "")));
    if (!assignments.length) return;
    source = assignments.join("\n").replace(/\*\*/g, "");
  }
  const { ids, unresolved } = resolveGroupMentions(source, members);
  if (unresolved || ids.length !== 1 || hasGroupBroadcastMention(source) || /还是|還是|或者|\bor\b|`/iu.test(source)) return {};
  return { targetId: ids[0] };
}

function directDecision(line: string, choices: number): boolean {
  const question = decisionText(line);
  // A direct request for consent or material need not end in a question mark.
  if (/^(?:[请請](?:您|你|用[户戶])?|(?:需要|需|等待)(?:您|你|用[户戶])的?)(?:[确確][认認]|授[权權]|批准|[选選][择擇]|提供|上[传傳])/u.test(question)
    || /^please (?:confirm|authorize|approve|choose|select|provide|upload)\b/iu.test(question)) return true;
  if (choices >= 2 && /^(?:[请請](?:你|您)?[选選]|[选選](?:哪|一)|(?:please )?(?:choose|pick|select)\b)/iu.test(question)) return true;
  if (!/[?？]$/u.test(question)) return false;
  if (/^(?:是否(?:同意|允[许許]|授[权權]|批准|[确確][认認]支付)|(?:may|can) I\b)/iu.test(question)) return true;
  if (namedTransfer.test(question) || startQuestion.test(question)) return true;
  // A question mark alone is common in headings, examples and peer discussion.
  return /^(?:[请請][问問][，, ]*)?(?:[你您](?:想|希望|要|需要|更|打算|[选選]|[觉覺]得|偏[好向]|[倾傾]向|方便|能否|可以|决定|決定)|(?:是否|还|還)?需要我|要不要|要我|是否[继繼][续續]|可以[继繼][续續]|[选選]哪)/u.test(question)
    || /^(?:(?:which|what|how)\b.*\byou\b|(?:would|could|can|do|will) you\b|(?:shall|should) I\b)/iu.test(question)
    || (choices >= 2 && /^(?:哪|如何|怎么|怎麼|which\b|what\b)/iu.test(question));
}

// A reported dependency on the reader's input can corroborate a supervisor wait,
// but a status report alone is not an instruction to stop the whole group.
const pendingUserInput = /^(?:(?:I |we )?(?:need|require|awaiting|waiting for|pending) your (?:[\p{L}-]+ ){0,5}(?:selection|choice|decision|approval|confirmation|permission|authorization|input|file|upload|response|answer)\b|(?:等待|[静靜]候|待|需(?:要)?)(?:您|你|用[户戶])的?(?:[决決]定|答[复覆]|回[复覆]|[选選][择擇]|意[见見]|素材|文件))/iu;

/** A final decision can precede a list/table. Only explicit routing markers are hidden in the UI. */
export function groupUserQuestion(text: string, members: readonly GroupMentionMember[] = [], mode: "direct" | "supervised" = "direct"):
  { marker?: [number, number]; handoff?: GroupHandoff } | undefined {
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
  if (!handle && !directDecision(line.trimStart(), choices) &&
      !(mode === "supervised" && pendingUserInput.test(decisionText(line)))) return;

  // Do not turn a quoted protocol example in an unfinished code fence into a pause.
  let fence = "";
  let start = 0;
  for (let i = 0; i < index; i++) {
    const row = lines[i]!;
    start += row.length + 1;
    fence = nextFence(row, fence);
  }
  if (fence) return;
  const marker: [number, number] | undefined = handle && prefix ? [start, start + prefix[0].length] : undefined;
  const question = decisionText(marker && prefix ? line.slice(prefix[0].length) : line);
  const handoff = choices ? undefined : transferProposal(question, lines, index, members);
  return { ...(marker ? { marker } : {}), ...(handoff ? { handoff } : {}) };
}

export function asksGroupUser(text: string, members: readonly GroupMentionMember[] = []): boolean {
  return Boolean(groupUserQuestion(text, members));
}
