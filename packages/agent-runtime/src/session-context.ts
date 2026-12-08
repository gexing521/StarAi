import { readSystemMessage } from "./system-transcript-journal.js";
import { recoverMalformedToolCalls } from "./tool-call-recovery.js";
/**
 * Project pi session entries into the model context.
 *
 * The runtime owns this synchronous projection because its transcript includes
 * desktop-only entries and persisted host checkpoints. It keeps the
 * `{ messages }` shape consumed by the agent loop.
 *
 * Context starts at the latest compaction (D203). Summary-first order keeps
 * recovery notices ahead of the messages they describe and retained reasoning
 * between the summary and the user tail (#296). A successful active-turn
 * checkpoint without reasoning to replay can follow its retained request so
 * the model resumes from the checkpoint.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { checkpointFallback, type UiMessage } from "@pi-desktop/shared";
import {
  createBranchSummaryMessage,
  createCompactionSummaryMessage,
} from "./pi-runtime-messages.js";
import type { Entry, MessageEntry } from "./pi-runtime-types.js";
import {
  retainedReasoningFromDetails,
  retainedReasoningToMessages,
  type ReasoningReplayIdentity,
} from "./reasoning-replay.js";

/**
 * Failed, aborted, and deferred assistants are transcript rows, not context.
 * An assistant with no content blocks is not worth resending either: the
 * runtime never appends one live, a restored transcript drops them, and a
 * provider would reject or silently skip it (D446).
 */
function isContextMessage(message: AgentMessage): boolean {
  return (
    message.role !== "assistant" ||
    (message.stopReason !== "error" &&
      message.stopReason !== "aborted" &&
      message.stopReason !== "deferred" &&
      message.content.length > 0)
  );
}

export type CompactionBoundaryRef = {
  throughMessageId: string;
  createdAt?: string;
};

/**
 * Choose a durable non-system transcript entry as the compaction boundary.
 * Internal `modelSystem` rows can be reordered or expire across reloads; if a
 * compaction anchors to one, a subsequent reload can shift the checkpoint and
 * drop newer messages. Falls back to the final entry only when the transcript
 * contains nothing but system rows.
 */
export function selectCompactionThroughMessageId(
  entries: readonly MessageEntry[],
): string | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (entry && entry.message.role !== "system") return entry.id;
  }
  return entries.at(-1)?.id;
}

/**
 * Resolve where a persisted compaction checkpoint sits inside `entries`.
 *
 * - Legacy checkpoints that were anchored to a teleported `system` row are
 *   healed forward to the last entry at or before `checkpoint.createdAt`.
 * - Immediately following pre-compaction `system` rows (e.g. an expired budget
 *   reminder persisted right before compaction) stay behind the boundary while
 *   newer post-compaction `system` rows remain after it.
 */
function isSystemEntry(entry: Entry | undefined): boolean {
  return entry?.type === "message" && entry.message.role === "system";
}

export function resolveCompactionBoundaryIndex(
  entries: readonly Entry[],
  checkpoint: CompactionBoundaryRef,
): number {
  let throughIndex = entries.findIndex(
    (entry) => entry.id === checkpoint.throughMessageId,
  );
  if (throughIndex < 0) return -1;

  const checkpointMs = checkpoint.createdAt
    ? Date.parse(checkpoint.createdAt)
    : Number.NaN;
  if (!Number.isFinite(checkpointMs) || checkpointMs <= 0) {
    return throughIndex;
  }

  if (isSystemEntry(entries[throughIndex])) {
    for (let index = entries.length - 1; index > throughIndex; index--) {
      const candidate = entries[index];
      if (
        candidate &&
        Number.isFinite(candidate.timestamp) &&
        candidate.timestamp <= checkpointMs
      ) {
        throughIndex = index;
        break;
      }
    }
  }

  while (
    isSystemEntry(entries[throughIndex + 1]) &&
    Number.isFinite(entries[throughIndex + 1].timestamp) &&
    entries[throughIndex + 1].timestamp <= checkpointMs
  ) {
    throughIndex++;
  }
  return throughIndex;
}

/**
 * Resolve a compaction boundary against ordered `UiMessage` rows (used by
 * transcript restoration and plugin context projection), applying the same
 * legacy system-anchor healing as `resolveCompactionBoundaryIndex`.
 */
export function resolveCompactionBoundaryRowId(
  orderedHistory: readonly UiMessage[],
  compaction?: CompactionBoundaryRef | null,
): string | undefined {
  if (!compaction?.throughMessageId) return undefined;
  let index = orderedHistory.findIndex(
    (row) => row.id === compaction.throughMessageId,
  );
  if (index < 0) return compaction.throughMessageId;

  const checkpointMs = compaction.createdAt
    ? Date.parse(compaction.createdAt)
    : Number.NaN;
  if (!Number.isFinite(checkpointMs) || checkpointMs <= 0) {
    return orderedHistory[index]?.id ?? compaction.throughMessageId;
  }

  if (orderedHistory[index]?.role === "system") {
    for (
      let candidateIndex = orderedHistory.length - 1;
      candidateIndex > index;
      candidateIndex--
    ) {
      const candidate = orderedHistory[candidateIndex];
      if (
        !candidate ||
        candidate.parentToolCallId ||
        candidate.nestedParentToolCallId
      ) {
        continue;
      }
      const candidateMs = Date.parse(candidate.createdAt);
      if (Number.isFinite(candidateMs) && candidateMs <= checkpointMs) {
        index = candidateIndex;
        break;
      }
    }
  }

  while (index + 1 < orderedHistory.length) {
    const next = orderedHistory[index + 1];
    if (
      !next ||
      next.role !== "system" ||
      next.parentToolCallId ||
      next.nestedParentToolCallId
    ) {
      break;
    }
    const nextMs = Date.parse(next.createdAt);
    if (!Number.isFinite(nextMs) || nextMs > checkpointMs) break;
    index++;
  }

  return orderedHistory[index]?.id ?? compaction.throughMessageId;
}

export function buildContextEntries(pathEntries: readonly Entry[]): Entry[] {
  for (let index = pathEntries.length - 1; index >= 0; index--) {
    const entry = pathEntries[index];
    if (entry?.type === "compaction") {
      return [entry, ...pathEntries.slice(index + 1)];
    }
  }
  return [...pathEntries];
}

export function sessionEntryToContextMessages(
  entry: Entry,
  identity?: ReasoningReplayIdentity,
): AgentMessage[] {
  switch (entry.type) {
    case "message":
      return isContextMessage(entry.message) ? [entry.message] : [];
    case "compaction": {
      const details = entry.details;
      const system = details && typeof details === "object" && "systemMessageJson" in details
        ? [readSystemMessage(details.systemMessageJson)] : [];
      const reasoning = identity?.requiresCompletionsReasoningReplay === false
        ? []
        : retainedReasoningToMessages(
            retainedReasoningFromDetails(details), entry.timestamp, identity,
          );
      const tail = entry.retainedTail.filter((message) => isContextMessage(message) &&
        !(message.role === "system" && system.length > 0));
      const resume = details && typeof details === "object" &&
        "retainedTailMode" in details && details.retainedTailMode === "active_turn" &&
        checkpointFallback(details) === undefined &&
        entry.summary.trim().length > 0 && reasoning.length === 0 &&
        tail.length === 1 && tail[0]?.role === "user";
      const summary = createCompactionSummaryMessage(
        entry.summary, entry.tokensBefore, entry.timestamp, Boolean(resume),
      );
      return resume
        ? [...system, ...tail, summary]
        : [...system, summary, ...reasoning, ...tail];
    }
    case "branch_summary":
      return entry.summary
        ? [
            createBranchSummaryMessage(
              entry.summary,
              entry.fromId,
              entry.timestamp,
            ),
          ]
        : [];
    case "custom":
      return [];
  }
}

export function buildSessionContext(
  pathEntries: readonly Entry[],
  identity?: ReasoningReplayIdentity,
): {
  messages: AgentMessage[];
} {
  return {
    messages: recoverMalformedToolCalls(buildContextEntries(pathEntries).flatMap((entry) =>
      sessionEntryToContextMessages(entry, identity),
    )),
  };
}
