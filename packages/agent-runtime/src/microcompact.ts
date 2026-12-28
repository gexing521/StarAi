import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ContextBudget } from "./context-budget.js";
import { usageToPi } from "./agent-messages.js";

export const MICROCOMPACT_SOFT_THRESHOLD_RATIO = 0.82;
const MIN_PRESSURE_RELIEF_RATIO = 0.15;
const PRESSURE_COOLDOWN_RESPONSES = 3;
export const MICROCOMPACT_KEEP_RECENT_TOOL_RESULTS = 5;
export const MICROCOMPACT_MIN_CLEAR_CHARS = 1_500;
export const MICROCOMPACT_SHORT_CACHE_TTL_MS = 5 * 60 * 1000;
export const MICROCOMPACT_LONG_CACHE_TTL_MS = 60 * 60 * 1000;
export const MAX_CONSECUTIVE_COMPACTION_FAILURES = 3;
export const MICROCOMPACT_CLEARED_PREFIX = "[Cleared old ";

const STATIC_ELIGIBLE_TOOLS = new Set([
  "Read",
  "Glob",
  "Grep",
  "Bash",
  "BrowserPreview",
]);

/**
 * Only bulky inspection/command/external tool outputs are eligible for in-place
 * microcompaction. Never clear `Skill`, `Write`, `Edit`, `TodoWrite`, `Task*`,
 * `asktool`, `SubmitPlan`, or `CompleteStage` results.
 */
export function isMicrocompactEligibleTool(toolName: string): boolean {
  return (
    STATIC_ELIGIBLE_TOOLS.has(toolName) ||
    toolName.startsWith("mcp_") ||
    toolName.startsWith("plugin_")
  );
}

export type MicrocompactTrigger = "cold_cache" | "soft_pressure";

export type MicrocompactOptions = {
  budget: Pick<ContextBudget, "tokens" | "hardLimit">;
  lastProviderResponseAt?: number;
  now?: number;
  useLongCache?: boolean;
  keepRecent?: number;
  minClearChars?: number;
  softThresholdRatio?: number;
};

export type MicrocompactResult = {
  messages: AgentMessage[];
  clearedCount: number;
  bytesFreed: number;
  trigger?: MicrocompactTrigger;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function toolResultTextLength(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  let total = 0;
  for (const block of content) {
    if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
      total += block.text.length;
    }
  }
  return total;
}

function alreadyCleared(content: unknown): boolean {
  if (typeof content === "string") return content.startsWith(MICROCOMPACT_CLEARED_PREFIX);
  if (!Array.isArray(content)) return false;
  return content.some(
    (block) =>
      isRecord(block) &&
      block.type === "text" &&
      typeof block.text === "string" &&
      block.text.startsWith(MICROCOMPACT_CLEARED_PREFIX),
  );
}

function hasImageBlock(content: unknown): boolean {
  return (
    Array.isArray(content) &&
    content.some((block) => isRecord(block) && block.type === "image")
  );
}

function indexToolCallTargets(messages: readonly AgentMessage[]): Map<string, string> {
  const targets = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const block of message.content as readonly unknown[]) {
      if (!isRecord(block) || block.type !== "toolCall") continue;
      const id = typeof block.id === "string" ? block.id : "";
      if (!id) continue;
      const args = isRecord(block.arguments) ? block.arguments : undefined;
      if (!args) continue;
      const raw =
        typeof args.path === "string"
          ? args.path
          : typeof args.file_path === "string"
            ? args.file_path
            : typeof args.pattern === "string"
              ? args.pattern
              : typeof args.command === "string"
                ? args.command.replace(/\s+/g, " ").trim().slice(0, 80)
                : undefined;
      if (raw) targets.set(id, raw);
    }
  }
  return targets;
}

function formatSizeKb(chars: number): string {
  return `${(chars / 1024).toFixed(1)} KB`;
}

function clearedPlaceholder(
  toolName: string,
  target: string | undefined,
  chars: number,
): string {
  const detail = target ? `${target}, ${formatSizeKb(chars)}` : formatSizeKb(chars);
  const hint =
    toolName === "Read" || toolName === "Grep" || toolName === "Glob"
      ? "re-read if needed"
      : "re-run if needed";
  return `${MICROCOMPACT_CLEARED_PREFIX}${toolName} result (${detail}); ${hint}]`;
}

/**
 * Cache-aware surgical tool-result pruning ahead of full LLM compaction.
 *
 * Fires only when either:
 * 1. The provider prompt cache has already gone cold (`idle > cacheTtlMs`),
 *    making clearing free of cache-invalidation cost; or
 * 2. At least 82% of the safe budget is in use and pruning can reclaim at
 *    least 15% in one pass. Never rewrite a hot prefix for a tiny saving.
 *
 * Never mutates persisted transcripts; preserves `toolCallId` / `toolName`
 * pairing and never touches the newest `keepRecent` tool results or errors.
 */
export function microcompactMessages(
  messages: AgentMessage[],
  opts: MicrocompactOptions,
): MicrocompactResult {
  const now = opts.now ?? Date.now();
  const cacheTtlMs = opts.useLongCache
    ? MICROCOMPACT_LONG_CACHE_TTL_MS
    : MICROCOMPACT_SHORT_CACHE_TTL_MS;
  const softRatio = opts.softThresholdRatio ?? MICROCOMPACT_SOFT_THRESHOLD_RATIO;
  const softThreshold = Math.max(1, Math.floor(opts.budget.hardLimit * softRatio));
  const softPressure = opts.budget.tokens >= softThreshold;
  const coldCache =
    opts.lastProviderResponseAt !== undefined &&
    now - opts.lastProviderResponseAt > cacheTtlMs;

  const trigger = coldCache ? "cold_cache" : softPressure ? "soft_pressure" : undefined;
  if (!trigger) {
    return { messages, clearedCount: 0, bytesFreed: 0 };
  }

  const keepRecent = Math.max(1, opts.keepRecent ?? MICROCOMPACT_KEEP_RECENT_TOOL_RESULTS);
  const minClearChars = Math.max(200, opts.minClearChars ?? MICROCOMPACT_MIN_CLEAR_CHARS);

  // A successful assistant reply is evidence that preceding tool results have
  // had a chance to reach the model. Never split the next, still-unseen batch,
  // even when steering or a failed request follows it.
  const toolResultIndices: number[] = [];
  let seenCount = 0;
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.role === "toolResult") toolResultIndices.push(i);
    if (msg.role === "assistant" && msg.stopReason !== "error" && msg.stopReason !== "aborted") {
      seenCount = toolResultIndices.length;
    }
  }
  const candidateCount = Math.min(seenCount, toolResultIndices.length - keepRecent);
  if (candidateCount <= 0) return { messages, clearedCount: 0, bytesFreed: 0 };
  const candidateIndices = toolResultIndices.slice(0, candidateCount);
  const targets = indexToolCallTargets(messages);
  let nextMessages: AgentMessage[] | undefined;
  let clearedCount = 0;
  let bytesFreed = 0;
  let firstChanged = messages.length;

  for (const index of candidateIndices) {
    const msg = messages[index] as AgentMessage & {
      toolCallId?: string;
      toolName?: string;
      content?: unknown;
      isError?: boolean;
    };
    if (msg.isError) continue;
    const toolName = typeof msg.toolName === "string" ? msg.toolName : "";
    if (!isMicrocompactEligibleTool(toolName)) continue;
    if (hasImageBlock(msg.content) || alreadyCleared(msg.content)) continue;
    const textChars = toolResultTextLength(msg.content);
    if (textChars < minClearChars) continue;

    const target =
      typeof msg.toolCallId === "string" ? targets.get(msg.toolCallId) : undefined;
    const replacementText = clearedPlaceholder(toolName, target, textChars);
    if (replacementText.length >= textChars) continue;

    if (!nextMessages) {
      nextMessages = [...messages];
      firstChanged = index;
    }
    nextMessages[index] = {
      ...msg,
      content: [{ type: "text", text: replacementText }],
    } as AgentMessage;
    clearedCount += 1;
    bytesFreed += textChars - replacementText.length;
  }

  // Four text characters per token is a conservative lower estimate for
  // CJK-heavy results. Count the replacement cost before committing a batch.
  if (!nextMessages || clearedCount === 0 ||
      (trigger === "soft_pressure" && bytesFreed / 4 < opts.budget.hardLimit * MIN_PRESSURE_RELIEF_RATIO)) {
    return { messages, clearedCount: 0, bytesFreed: 0 };
  }
  // Usage after the first replacement measured a different prefix. Keep any
  // earlier valid anchor and re-estimate the changed tail. Never edit billed
  // usage on the transcript or invalidate a later, newly received response.
  for (let i = firstChanged + 1; i < nextMessages.length; i++) {
    const message = nextMessages[i];
    if (message.role === "assistant") {
      nextMessages[i] = { ...message, usage: usageToPi(undefined) };
    }
  }
  return {
    messages: nextMessages,
    clearedCount,
    bytesFreed,
    trigger,
  };
}

/** Keep the request-only projection stable through live transcript rebuilds.
 * Original messages remain available for durable checkpoints and the UI. */
export class MicrocompactWindow {
  private readonly projected = new WeakMap<AgentMessage, AgentMessage>();
  private coolingDown = 0;

  noteResponse(): void {
    if (this.coolingDown > 0) this.coolingDown--;
  }

  project(messages: AgentMessage[]): AgentMessage[] {
    return messages.map(message => this.projected.get(message) ?? message);
  }

  prune(messages: AgentMessage[], options: MicrocompactOptions): MicrocompactResult {
    const result = microcompactMessages(messages, this.coolingDown > 0
      ? { ...options, softThresholdRatio: Infinity } : options);
    if (result.trigger === "soft_pressure") this.coolingDown = PRESSURE_COOLDOWN_RESPONSES;
    if (result.clearedCount) {
      for (let i = 0; i < messages.length; i++) {
        if (result.messages[i] !== messages[i]) this.projected.set(messages[i], result.messages[i]);
      }
    }
    return result;
  }
}

/**
 * Cross-turn compaction circuit breaker (matching Claude Code's
 * `MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3`). Prevents infinite compaction
 * thrashing when an uncompactable prefix or failing summary endpoint repeats
 * across turns.
 */
export class CompactionCircuitBreaker {
  private consecutiveFailures = 0;

  constructor(private readonly maxFailures = MAX_CONSECUTIVE_COMPACTION_FAILURES) {}

  recordFailure(): boolean {
    this.consecutiveFailures += 1;
    return this.isOpen();
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
  }

  reset(): void {
    this.consecutiveFailures = 0;
  }

  isOpen(): boolean {
    return this.consecutiveFailures >= this.maxFailures;
  }

  get failures(): number {
    return this.consecutiveFailures;
  }
}

export const CONTEXT_COMPACTION_TOOL_NAME = "new_context";
export const CONTEXT_REMINDER_MIN_TOKENS = 8_000;
export const CONTEXT_REMINDER_MAX_TOKENS = 32_000;
export const CONTEXT_REMINDER_RATIO = 0.15;
export const CONTEXT_FALLBACK_REMINDER_TOKENS = 2_000;

export function contextBudgetReminder(remaining: number): string {
  return [
    "<context_budget>",
    `About ${remaining.toLocaleString("en-US")} tokens of working context remain before this conversation is compacted.`,
    "Start closing out: write anything durable to files, and prefer targeted reads over broad exploration.",
    `You may call ${CONTEXT_COMPACTION_TOOL_NAME} to start the new window yourself once the current step is at a clean stopping point.`,
    "</context_budget>",
  ].join("\n");
}

export function contextFallbackReminder(): string {
  return [
    "<context_budget>",
    "The working context is at its limit: the next request compacts this conversation automatically.",
    "Write down now, in this turn, whatever must survive — file paths, decisions, and the exact next step — because unsummarized detail will not be available afterwards.",
    "</context_budget>",
  ].join("\n");
}
