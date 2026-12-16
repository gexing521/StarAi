import type { EmployeeAvatarTone } from "./employee-profile.js";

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

export type GroupChatConfig = {
  /** Ordered employee IDs in the group. */
  memberIds: string[];
  /** Optional designated leader/host employee ID (defaults to first member). */
  leaderId?: string;
  /** Active collaboration mode controlling auto-routing & multi-speaker order. */
  mode: GroupCollaborationMode;
  /** Employees temporarily muted from auto-routing (explicit @mention still warns/skips). */
  mutedIds?: string[];
  /** Hard cap on autonomous follow-up turns per user message (1..6, default 4). */
  maxRounds?: number;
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
  | "router"
  | "handoff"
  | "parallel"
  | "debate"
  | "summary"
  | "direct";

export type GroupRouteMeta = {
  kind: GroupRouteKind;
  round?: number;
  maxRounds?: number;
  reason?: string;
  citations?: GroupKnowledgeCitation[];
};

export type GroupRunState = {
  sessionId: string;
  running: boolean;
  activeSpeakerIds: string[];
  queuedSpeakerIds: string[];
  writeLockOwnerId?: string;
  round: number;
  maxRounds: number;
  routingReason?: string;
};

export type ProjectedHistoryMessage = {
  role: "user" | "assistant";
  content: string;
};

export type GroupHistoryInputMessage = {
  role: "user" | "assistant" | "system" | "tool";
  content: string;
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
  const topic =
    typeof raw?.topic === "string" && raw.topic.trim()
      ? raw.topic.trim().slice(0, 500)
      : undefined;

  return {
    memberIds,
    ...(leaderId ? { leaderId } : {}),
    mode,
    ...(mutedIds.length ? { mutedIds } : {}),
    maxRounds: clampGroupMaxRounds(raw?.maxRounds),
    ...(sharedKnowledgePaths.length ? { sharedKnowledgePaths } : {}),
    ...(topic ? { topic } : {}),
  };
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
): ProjectedHistoryMessage[] {
  const projected: ProjectedHistoryMessage[] = [];

  const pushMessage = (role: "user" | "assistant", text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const prev = projected[projected.length - 1];
    if (prev && prev.role === role) {
      prev.content = `${prev.content}\n\n${trimmed}`;
      return;
    }
    projected.push({ role, content: trimmed });
  };

  for (const msg of messages) {
    if (msg.role === "system" || msg.role === "tool") continue;
    if (msg.status === "error") continue;
    const body = (msg.content ?? "").trim();
    if (!body) continue;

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

    pushMessage("user", `[用户]:\n${body}`);
  }

  return projected;
}

/**
 * Extract explicit `@member` mentions from a user message without false
 * positives on email addresses (`a@b.com`). Matches displayName or id.
 */
export function extractGroupMentions(
  text: string,
  members: readonly { id: string; displayName: string; name?: string }[],
): string[] {
  if (!text || !members.length) return [];
  const matches: Array<{ index: number; id: string }> = [];
  const seen = new Set<string>();

  // Sort longest tokens first so "@苏禾PM" matches before "@苏禾".
  const candidates = members
    .flatMap((member) => {
      const aliases = new Set<string>();
      if (member.displayName.trim()) aliases.add(member.displayName.trim());
      if (member.name?.trim()) aliases.add(member.name.trim());
      if (member.id.trim()) aliases.add(member.id.trim());
      return [...aliases].map((alias) => ({ id: member.id, alias }));
    })
    .sort((a, b) => b.alias.length - a.alias.length);

  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== "@") continue;
    // Reject email-like prefixes (word char immediately preceding @).
    if (i > 0 && /[A-Za-z0-9._%+-]/.test(text[i - 1]!)) continue;
    const rest = text.slice(i + 1);
    for (const candidate of candidates) {
      if (rest.toLowerCase().startsWith(candidate.alias.toLowerCase())) {
        const after = rest[candidate.alias.length];
        const validBoundary =
          after === undefined ||
          /[\s,，.。!！?？:：;；)）\]】/]/.test(after);
        if (validBoundary && !seen.has(candidate.id)) {
          seen.add(candidate.id);
          matches.push({ index: i, id: candidate.id });
        }
        break;
      }
    }
  }

  return matches.sort((a, b) => a.index - b.index).map((item) => item.id);
}
