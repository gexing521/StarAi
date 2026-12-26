import type { Model, SimpleStreamOptions } from "@earendil-works/pi-ai";

/**
 * Move the Codex system prompt out of the top-level `instructions` field.
 *
 * GPT-6.2 stopped computing prompt-cache prefixes over the `instructions`
 * field: the adapter puts the whole system prompt there, so every turn of a
 * session re-bills it as uncached input even though it never changes
 * (issue #2419). GPT-6.1 and earlier still cache it, and the plain
 * `openai-responses` path already sends the system prompt as a leading
 * `developer` message inside `input`, so only the codex adapter on a
 * `gpt-6.2` model gets rewritten. The rewrite is idempotent: once the prompt
 * lives in `input`, the top-level field is gone and the hook returns
 * undefined, which keeps upstream's eventual fix a no-op here.
 */
/**
 * Match `gpt-6.2` and newer Codex models (`gpt-6.2*`, `gpt-6.3*`, `gpt-7.*`,
 * etc.) that no longer compute prompt-cache prefixes over the top-level
 * `instructions` field. `gpt-6.1` and earlier (`gpt-6-astra`, `gpt-5.6-luna`)
 * still cache `instructions` natively and stay untouched.
 */
const GPT_VERSION_RE = /^gpt-(\d+)(?:\.(\d+))?(?:$|[-_])/i;

function needsDeveloperMessageInstructions(model: Model<any>): boolean {
  if (model.provider !== "openai-codex") return false;
  const match = GPT_VERSION_RE.exec(String(model.id));
  if (!match) return false;
  const major = Number(match[1]);
  const minor = match[2] !== undefined ? Number(match[2]) : 0;
  return major > 6 || (major === 6 && minor >= 2);
}

export function codexCacheableInstructions(payload: unknown, model: Model<any>): unknown | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  if (!needsDeveloperMessageInstructions(model)) return undefined;
  const record = payload as Record<string, unknown>;
  const instructions = record.instructions;
  if (typeof instructions !== "string" || instructions.length === 0) return undefined;
  const input = Array.isArray(record.input) ? record.input : [];
  const rest = { ...record };
  // The field is dropped outright, matching the OpenCode fix: the Codex
  // backend rejects nothing about a missing `instructions`, while an empty
  // string would ask the model to treat the turn as instruction-less.
  delete rest.instructions;
  return {
    ...rest,
    input: [
      {
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: instructions }],
      },
      ...input,
    ],
  };
}

/**
 * Innermost payload hook: the extension chain above it must see the
 * rewritten body, and pi-ai applies `onPayload` before the WebSocket/SSE
 * branch, so both transports ride the same rewrite.
 */
export function withCodexCacheableInstructions(
  options: SimpleStreamOptions,
  model: Model<any>,
): SimpleStreamOptions {
  if (!needsDeveloperMessageInstructions(model)) {
    return options;
  }
  return {
    ...options,
    onPayload: async (payload, payloadModel) => {
      const rewritten = await options.onPayload?.(payload, payloadModel);
      return codexCacheableInstructions(rewritten ?? payload, payloadModel) ?? rewritten ?? payload;
    },
  };
}

/**
 * Upgrade pi-ai's hardcoded `"low"` Codex `text.verbosity` fallback to
 * `"medium"` (unless already set to a non-default value) so Codex responses
 * preserve concise verification details instead of over-compressing output.
 */
export function codexDefaultVerbosity(
  payload: unknown,
  model: Model<any>,
  verbosity: "low" | "medium" | "high" = "medium",
): unknown | undefined {
  if (model.api !== "openai-codex-responses") return undefined;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const record = payload as Record<string, unknown>;
  const text = record.text;
  if (!text || typeof text !== "object" || Array.isArray(text)) return undefined;
  const textRecord = text as Record<string, unknown>;
  if (textRecord.verbosity !== "low" || verbosity === "low") return undefined;
  return {
    ...record,
    text: { ...textRecord, verbosity },
  };
}

export function withCodexDefaultVerbosity(
  options: SimpleStreamOptions,
  model: Model<any>,
  verbosity: "low" | "medium" | "high" = "medium",
): SimpleStreamOptions {
  if (model.api !== "openai-codex-responses" || verbosity === "low") {
    return options;
  }
  return {
    ...options,
    onPayload: async (payload, payloadModel) => {
      const rewritten = await options.onPayload?.(payload, payloadModel);
      return codexDefaultVerbosity(rewritten ?? payload, payloadModel, verbosity) ?? rewritten ?? payload;
    },
  };
}
