import type { MessageUsage, UiMessage } from "@pi-desktop/shared";
import type { AssistantActivityItem, AssistantTurnEntry, AssistantTurnPart } from "./assistant-turns";
import { projectAssistantCommentary } from "./assistant-commentary";
import {
  completeStageHasStructuredReport,
  formatCompleteStageResponse,
  isSettledCompleteStageTool,
} from "./mode-stage-completion";

const contentFacts = new WeakMap<UiMessage, { trimmedContent: string; hasContent: boolean }>();

/** Renderer snapshots are immutable; a same-id replacement is a new cache key. */
export function messageContentFacts(message: UiMessage) {
  let facts = contentFacts.get(message);
  if (!facts) {
    const trimmedContent = (message.content || "").trim();
    facts = { trimmedContent, hasContent: Boolean(trimmedContent) };
    contentFacts.set(message, facts);
  }
  return facts;
}

export type AssistantTurnSummary = {
  messages: UiMessage[];
  tools: UiMessage[];
  activityItems: AssistantActivityItem[];
  toolItems: Extract<AssistantActivityItem, { kind: "tool" }>[];
  generatedImages: UiMessage[];
  generatedVideos: UiMessage[];
  generatedAudios: UiMessage[];
  actionMessage?: UiMessage;
  metaMessage?: UiMessage;
  latestUsageMessage?: UiMessage;
  usage?: MessageUsage;
  responseDurationMs?: number;
  responseOutputTokens?: number;
  responseOutputEstimated: boolean;
  hasError: boolean;
  streaming: boolean;
  hasContent: boolean;
  process: AssistantTurnPart[];
  responses: Extract<AssistantTurnPart, { kind: "message" }>[];
};

const summaries = new WeakMap<readonly AssistantTurnPart[], AssistantTurnSummary>();

/**
 * Share content facts between the transcript and composer without joining the
 * reply on a stream tick. A changed turn still scans references/metadata, not
 * old text. Key by the immutable parts snapshot, not a mutable "latest turn",
 * so deferred and retained panes can safely request older snapshots.
 */
export function getAssistantTurnSummary(entry: AssistantTurnEntry): AssistantTurnSummary {
  const cached = summaries.get(entry.parts);
  if (cached) return cached;
  const result: AssistantTurnSummary = {
    messages: [], tools: [], activityItems: [], toolItems: [], generatedImages: [], generatedVideos: [], generatedAudios: [],
    responseOutputEstimated: false, hasError: false, streaming: false,
    hasContent: false, process: [], responses: [],
  };
  const last = entry.parts.at(-1);
  const answer = last?.kind === "message" && messageContentFacts(last.message).hasContent ? last : undefined;
  const penultimate = entry.parts.length >= 2 ? entry.parts[entry.parts.length - 2] : undefined;
  let pairedBeforeLastReply: Extract<AssistantTurnPart, { kind: "message" }> | undefined;
  for (const part of entry.parts) {
    if (part.kind === "activity") {
      result.process.push(part);
      for (const item of part.items) {
        result.activityItems.push(item);
        if (item.kind !== "tool") continue;
        result.toolItems.push(item);
        result.tools.push(item.message);
        if (item.message.toolName === "GenerateImages") result.generatedImages.push(item.message);
        if (item.message.toolName === "GenerateVideo") result.generatedVideos.push(item.message);
        if (item.message.toolName === "GenerateAudio") result.generatedAudios.push(item.message);
      }
      continue;
    }
    const message = part.message;
    result.messages.push(message);
    const projection = projectAssistantCommentary(message);
    if (projection) {
      for (const progress of projection.progress) result.process.push(progress);
    }
    const reply = projection?.reply ?? part;
    const hasReply = messageContentFacts(reply.message).hasContent;
    // Only the marked prose moves. A notice/error still belongs to its row,
    // and usage and timing below count the source message, not display parts.
    if (!projection || hasReply || message.error || message.outputTruncated) {
      if (part === answer || message.error) result.responses.push(reply);
      else {
        result.process.push(reply);
        if (part === penultimate && hasReply) pairedBeforeLastReply = reply;
      }
    }
    if (hasReply) {
      result.actionMessage = reply.message;
      result.hasContent = true;
    }
    if (message.modelId || message.usage || message.responseDurationMs || message.responseOutputTokens) {
      result.metaMessage = message;
    }
    result.hasError ||= Boolean(message.error);
    result.streaming ||= message.status === "streaming";
    const duration = message.responseDurationMs;
    if (typeof duration === "number" && Number.isFinite(duration) && duration > 0) {
      result.responseDurationMs = (result.responseDurationMs ?? 0) + duration;
    }
    const output = message.usage?.outputTokens ?? message.responseOutputTokens;
    if (typeof output === "number" && Number.isFinite(output) && output > 0) {
      result.responseOutputTokens = (result.responseOutputTokens ?? 0) + output;
    }
    result.responseOutputEstimated ||= (!message.usage || message.usage.outputTokens <= 0) &&
      typeof message.responseOutputTokens === "number" && message.responseOutputTokens > 0;
    if (message.usage) {
      result.latestUsageMessage = message;
      const usage = result.usage ??= { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
      usage.inputTokens += message.usage.inputTokens ?? 0;
      usage.outputTokens += message.usage.outputTokens ?? 0;
      usage.totalTokens += message.usage.totalTokens ?? 0;
      for (const key of ["cacheReadTokens", "cacheWriteTokens", "reasoningTokens"] as const) {
        if (message.usage[key] !== undefined) usage[key] = (usage[key] ?? 0) + (message.usage[key] ?? 0);
      }
    }
  }
  // Staged mode runs (such as Goal mode) terminate the turn directly on a
  // settled `CompleteStage` call with no trailing assistant message. Surface
  // the completion output outside the collapsed process disclosure so the user
  // can read the result without expanding every tool step.
  if (result.responses.length === 0 && last?.kind === "activity") {
    const lastItem = last.items.at(-1);
    if (lastItem?.kind === "tool" && isSettledCompleteStageTool(lastItem.message)) {
      const completeStageTool = lastItem.message;
      const completionText = formatCompleteStageResponse(completeStageTool);
      const onlyCompleteStageTool = last.items.every(
        (item) => item.kind !== "tool" || item.message === completeStageTool,
      );
      const pairedReply = onlyCompleteStageTool ? pairedBeforeLastReply : undefined;
      const pairedText = pairedReply ? messageContentFacts(pairedReply.message).trimmedContent : "";
      const promotePaired = Boolean(
        pairedReply &&
        !completeStageHasStructuredReport(completeStageTool) &&
        (!completionText || pairedText.length > completionText.length),
      );
      if (promotePaired && pairedReply) {
        const index = result.process.lastIndexOf(pairedReply);
        if (index >= 0) result.process.splice(index, 1);
        result.responses.push(pairedReply);
      } else if (completionText) {
        const completionMessage: UiMessage = {
          id: `${completeStageTool.id}:complete-stage`,
          role: "assistant",
          content: completionText,
          createdAt: completeStageTool.toolCompletedAt ?? completeStageTool.createdAt,
          status: "complete",
        };
        result.responses.push({
          kind: "message",
          sourceMessageId: completeStageTool.id,
          message: completionMessage,
        });
        result.hasContent = true;
        if (!result.actionMessage) {
          // Keep actionMessage anchored on a persisted assistant row so Fork/Retry stay valid.
          result.actionMessage = result.messages.at(-1);
        }
      } else if (pairedReply) {
        const index = result.process.lastIndexOf(pairedReply);
        if (index >= 0) result.process.splice(index, 1);
        result.responses.push(pairedReply);
      }
    }
  }
  summaries.set(entry.parts, result);
  return result;
}

/** Do not retain duplicated reply text in the session-wide projection cache. */
export function getAssistantTurnContent(entry: AssistantTurnEntry): string {
  const summary = getAssistantTurnSummary(entry);
  const messageParts = summary.messages
    .map((message) => messageContentFacts(projectAssistantCommentary(message)?.reply.message ?? message).trimmedContent)
    .filter(Boolean);
  const extraParts = summary.responses
    .filter((part) => part.sourceMessageId !== undefined)
    .map((part) => messageContentFacts(part.message).trimmedContent)
    .filter((text) => Boolean(text) && !messageParts.includes(text));
  return [...messageParts, ...extraParts].join("\n\n");
}

/** Preserve a derived input when only unrelated text/thinking items changed. */
export function reuseReferences<T>(previous: readonly T[] | undefined, next: T[]): T[] {
  if (previous === next) return next;
  return previous && previous.length === next.length && previous.every((item, index) => item === next[index])
    ? previous as T[] : next;
}
