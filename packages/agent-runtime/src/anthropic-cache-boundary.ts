import type { Api, Message, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { isStarAiProviderId } from "@pi-desktop/shared";
import { supportsMidConversationSystemMessages } from "./output-cap.js";
import { SKILL_SECTION_PREFIX } from "./plugin-skills-prompt.js";

const LONG_RESPONSES_CACHE_MODEL_RE =
  /^(?:gpt-4\.1(?=$|-\d{4})|gpt-5\.[1-9]\d*(?:$|[-_])|gpt-[6-9]\d*(?:\.\d+)?(?:$|[-_]))/i;
const SHORT_CACHE_TIER_SUFFIX_RE = /(?:^|[-_])(?:mini|nano)(?:$|[-_])/i;
const LONG_ANTHROPIC_CACHE_MODEL_RE =
  /^claude-(?:(?:sonnet|opus|haiku)-4|4|fable|mythos|sonnet-5|opus-5|haiku-5|5)/i;

const ANTHROPIC_MAX_CACHE_BREAKPOINTS = 4;
const SMALL_IDENTITY_BLOCK_MAX_CHARS = 200;

export const RECOVERY_NUDGE_SECTION = "recovery_nudge";

/**
 * Only opt into `cacheRetention: "long"` on OpenAI Responses models known to
 * accept extended prompt-cache retention (`prompt_cache_retention: "24h"` or
 * `prompt_cache_options: { ttl: "30m" }`), avoiding HTTP 400 rejections on
 * older/smaller models (`gpt-4o`, `o3`, `gpt-5-mini`) or non-GPT models.
 */
export function supportsLongResponsesCache(
  model: {
    id: string;
    api: string;
    baseUrl: string;
    compat?: unknown;
  },
  provider: { id?: string; vendorKey?: string },
): boolean {
  if (model.api !== "openai-responses") return false;
  const compat = isRecord(model.compat) ? model.compat : undefined;
  if (compat?.supportsLongCacheRetention === false) return false;
  if (compat?.supportsLongCacheRetention === true) return true;
  const trustedEndpoint =
    isStarAiProviderId(provider.id) ||
    provider.vendorKey === "openai" ||
    model.baseUrl.startsWith("https://api.openai.com");
  if (!trustedEndpoint) return false;
  if (compat?.supportsExplicitPromptCacheMode === true) return true;
  const bareId = model.id.trim().split("/").at(-1) ?? "";
  return (
    LONG_RESPONSES_CACHE_MODEL_RE.test(bareId) &&
    !SHORT_CACHE_TIER_SUFFIX_RE.test(bareId)
  );
}

/**
 * Opt into `cacheRetention: "long"` (`ttl: "1h"`) on Anthropic Messages models
 * hosted on trusted endpoints (StarAI managed relay or direct Anthropic) that
 * support 1-hour ephemeral prompt caching, avoiding repeated 5-minute TTL
 * misses during multi-tool turns or user think time.
 */
export function supportsLongAnthropicCache(
  model: {
    id: string;
    api: string;
    baseUrl: string;
    compat?: unknown;
  },
  provider: { id?: string; vendorKey?: string },
): boolean {
  if (model.api !== "anthropic-messages") return false;
  const compat = isRecord(model.compat) ? model.compat : undefined;
  if (compat?.supportsLongCacheRetention === false) return false;
  if (compat?.supportsLongCacheRetention === true) return true;
  // A managed relay can route the same model name to different backends.
  // Its vendor label is not a guarantee of one-hour retention support.
  if (isStarAiProviderId(provider.id)) return false;
  const trustedEndpoint = provider.vendorKey === "anthropic" ||
    /^https:\/\/api\.anthropic\.com(?:\/|$)/i.test(model.baseUrl);
  if (!trustedEndpoint) return false;
  const bareId = model.id.trim().split("/").at(-1) ?? "";
  return LONG_ANTHROPIC_CACHE_MODEL_RE.test(bareId);
}

/**
 * Build the static prefix of a desktop system prompt (`runtime` + `skills` +
 * sorted `skill:*` sections). Everything after this prefix (`context`,
 * path-scoped rules, mode briefs, `tool_activation`) is session-dynamic.
 */
export function staticDesktopSystemPrefix(
  sections: Record<string, string | undefined>,
): string | undefined {
  const staticNames = [
    "runtime",
    "skills",
    ...Object.keys(sections)
      .filter((name) => name.startsWith(SKILL_SECTION_PREFIX))
      .sort((a, b) => a.localeCompare(b)),
  ];
  const joined = staticNames
    .map((name) => sections[name])
    .filter((value): value is string => Boolean(value))
    .join("\n\n");
  return joined.length > 0 ? joined : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function countCacheControlBlocks(value: unknown): number {
  if (Array.isArray(value)) {
    let total = 0;
    for (const item of value) total += countCacheControlBlocks(item);
    return total;
  }
  if (!isRecord(value)) return 0;
  let total = "cache_control" in value && value.cache_control != null ? 1 : 0;
  if (Array.isArray(value.content)) {
    total += countCacheControlBlocks(value.content);
  }
  return total;
}

function totalAnthropicCacheBreakpoints(record: Record<string, unknown>): number {
  return (
    countCacheControlBlocks(record.system) +
    countCacheControlBlocks(record.tools) +
    countCacheControlBlocks(record.messages)
  );
}

/**
 * Split a monolithic Anthropic `params.system` text block at the exact
 * static/dynamic prefix boundary so dynamic changes (`AGENTS.md` directory
 * switches, mode transitions, memory edits, optional tools) do not invalidate
 * the large static `runtime` + `skills` prompt-cache prefix.
 *
 * Strictly preserves Anthropic's 4-breakpoint ceiling across tools, system,
 * and messages.
 */
export function splitAnthropicSystemPrompt(
  payload: unknown,
  model: Model<Api>,
  staticPrefix: string | undefined,
): unknown | undefined {
  if (model.api !== "anthropic-messages" || !staticPrefix) return undefined;
  if (!isRecord(payload) || !Array.isArray(payload.system)) return undefined;

  const prefixWithSeparator = `${staticPrefix}\n\n`;
  let targetIndex = -1;
  for (let i = payload.system.length - 1; i >= 0; i -= 1) {
    const block = payload.system[i];
    if (
      isRecord(block) &&
      block.type === "text" &&
      typeof block.text === "string" &&
      block.text.startsWith(prefixWithSeparator) &&
      block.text.length > prefixWithSeparator.length
    ) {
      targetIndex = i;
      break;
    }
  }
  if (targetIndex < 0) return undefined;

  const targetBlock = payload.system[targetIndex] as Record<string, unknown>;
  const fullText = targetBlock.text as string;
  const dynamicSuffix = fullText.slice(prefixWithSeparator.length);
  if (dynamicSuffix.trim().length === 0) return undefined;

  const cacheControl = targetBlock.cache_control;
  const nextSystem = payload.system.map((block) =>
    isRecord(block) ? { ...block } : block,
  );
  const currentTotal = totalAnthropicCacheBreakpoints(payload);

  // If splitting adds one breakpoint beyond Anthropic's 4-breakpoint limit,
  // reclaim a marker from a tiny identity prefix block (e.g. OAuth 12-token
  // CLI header below Anthropic's minimum cacheable block size) so both the
  // large static prefix and dynamic context stay cached within the 4-slot cap.
  let canMarkBoth = cacheControl != null && currentTotal + 1 <= ANTHROPIC_MAX_CACHE_BREAKPOINTS;
  if (cacheControl != null && !canMarkBoth) {
    for (let i = 0; i < targetIndex; i += 1) {
      const prior = nextSystem[i];
      if (
        isRecord(prior) &&
        prior.type === "text" &&
        typeof prior.text === "string" &&
        prior.text.length <= SMALL_IDENTITY_BLOCK_MAX_CHARS &&
        prior.cache_control != null
      ) {
        delete prior.cache_control;
        canMarkBoth = true;
        break;
      }
    }
  }

  const staticBlock: Record<string, unknown> = {
    ...targetBlock,
    text: staticPrefix,
    ...(cacheControl != null ? { cache_control: cacheControl } : {}),
  };
  const dynamicBlock: Record<string, unknown> = {
    ...targetBlock,
    text: dynamicSuffix,
  };
  if (canMarkBoth && cacheControl != null) {
    dynamicBlock.cache_control = cacheControl;
  } else {
    delete dynamicBlock.cache_control;
  }

  nextSystem.splice(targetIndex, 1, staticBlock, dynamicBlock);
  return {
    ...payload,
    system: nextSystem,
  };
}

export function withAnthropicCacheBoundary(
  options: SimpleStreamOptions,
  model: Model<Api>,
  getStaticPrefix: () => string | undefined,
): SimpleStreamOptions {
  if (model.api !== "anthropic-messages") return options;
  const previousOnPayload = options.onPayload;
  return {
    ...options,
    onPayload: async (payload, payloadModel) => {
      const base = await previousOnPayload?.(payload, payloadModel);
      const current = base ?? payload;
      return splitAnthropicSystemPrompt(current, payloadModel, getStaticPrefix()) ?? current;
    },
  };
}

/**
 * Append a transient, request-only recovery nudge at the tail of the wire
 * transcript instead of rewriting the leading system prompt (index 0), which
 * would invalidate 100% of the provider prompt cache twice (on retry and on
 * cleanup). Mirrors `withContextBudgetReminder`.
 */
export function appendRequestTailNudge(
  messages: Message[],
  model: Model<Api>,
  nudge: string | undefined,
): Message[] {
  if (!nudge) return messages;
  const timestamp = messages.reduce(
    (latest, message) => Math.max(latest, message.timestamp + 1),
    Date.now(),
  );
  const message: Message = supportsMidConversationSystemMessages(model)
    ? {
        role: "system",
        content: "",
        sections: { [RECOVERY_NUDGE_SECTION]: nudge },
        timestamp,
      }
    : {
        role: "user",
        content: [{ type: "text", text: nudge }],
        timestamp,
      };
  return [...messages, message];
}
