import type { Api, Message, Model } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
  appendRequestTailNudge,
  RECOVERY_NUDGE_SECTION,
  splitAnthropicSystemPrompt,
  staticDesktopSystemPrefix,
  supportsLongAnthropicCache,
  withAnthropicCacheBoundary,
} from "./anthropic-cache-boundary.js";

function anthropicModel(
  id: string,
  overrides: Partial<Model<"anthropic-messages">> = {},
): Model<"anthropic-messages"> {
  return {
    id,
    name: id,
    api: "anthropic-messages",
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200_000,
    maxTokens: 8_192,
    ...overrides,
  };
}

describe("supportsLongAnthropicCache", () => {
  const starai = { id: "starai-managed" };
  const anthropic = { id: "account", vendorKey: "anthropic" };
  const custom = { id: "custom" };

  it("defaults to 1h only on direct Claude 4+ bindings and respects explicit relay capabilities", () => {
    for (const id of [
      "claude-sonnet-4-5-20250929",
      "claude-opus-4-6",
      "claude-haiku-4-5",
      "anthropic/claude-opus-4-7",
      "claude-fable-5-2",
    ]) {
      const relay = { ...starai, vendorKey: "anthropic" };
      const baseUrl = "https://starailink.top/v1";
      expect(supportsLongAnthropicCache(anthropicModel(id, { baseUrl }), relay)).toBe(false);
      expect(supportsLongAnthropicCache(anthropicModel(id, { baseUrl, compat: { supportsLongCacheRetention: true } }), relay)).toBe(true);
      expect(supportsLongAnthropicCache(anthropicModel(id), anthropic)).toBe(true);
    }
  });

  it("excludes older Claude 3.x models, untrusted proxies, and explicit opt-outs", () => {
    expect(supportsLongAnthropicCache(anthropicModel("claude-3-5-sonnet-20241022"), starai)).toBe(false);
    expect(supportsLongAnthropicCache(anthropicModel("claude-opus-4-6", { baseUrl: "https://proxy.example/v1" }), custom)).toBe(false);
    expect(
      supportsLongAnthropicCache(
        anthropicModel("claude-opus-4-6", { compat: { supportsLongCacheRetention: false } }),
        starai,
      ),
    ).toBe(false);
    expect(
      supportsLongAnthropicCache(
        anthropicModel("custom-claude", { baseUrl: "https://proxy.example/v1", compat: { supportsLongCacheRetention: true } }),
        custom,
      ),
    ).toBe(true);
  });
});

describe("splitAnthropicSystemPrompt & withAnthropicCacheBoundary", () => {
  it("extracts static runtime + sorted skills prefix cleanly", () => {
    const prefix = staticDesktopSystemPrefix({
      runtime: "RUNTIME RULES",
      skills: "SKILLS HEADER",
      "skill:b": "SKILL B",
      "skill:a": "SKILL A",
      context: "DYNAMIC CONTEXT",
      tool_activation: "{}",
    });
    expect(prefix).toBe("RUNTIME RULES\n\nSKILLS HEADER\n\nSKILL A\n\nSKILL B");
  });

  it("splits monolithic Anthropic system prompt into static and dynamic cached blocks within 4 breakpoints", async () => {
    const model = anthropicModel("claude-sonnet-4-6");
    const staticPrefix = "RUNTIME RULES\n\nSKILLS";
    const dynamicSuffix = "# Environment\n- Workspace\n\n# Project rules";
    const payload = {
      model: model.id,
      system: [
        {
          type: "text",
          text: `${staticPrefix}\n\n${dynamicSuffix}`,
          cache_control: { type: "ephemeral", ttl: "1h" },
        },
      ],
      tools: [{ name: "Read", cache_control: { type: "ephemeral", ttl: "1h" } }],
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "hello", cache_control: { type: "ephemeral", ttl: "1h" } }],
        },
      ],
    };

    const options = withAnthropicCacheBoundary({}, model, () => staticPrefix);
    const rewritten = (await options.onPayload?.(payload, model)) as { system: Array<Record<string, unknown>> };
    expect(rewritten.system).toHaveLength(2);
    expect(rewritten.system[0]).toEqual({
      type: "text",
      text: staticPrefix,
      cache_control: { type: "ephemeral", ttl: "1h" },
    });
    expect(rewritten.system[1]).toEqual({
      type: "text",
      text: dynamicSuffix,
      cache_control: { type: "ephemeral", ttl: "1h" },
    });
  });

  it("keeps OAuth requests at or below 4 total cache breakpoints by reclaiming tiny identity marker", () => {
    const model = anthropicModel("claude-opus-4-6");
    const staticPrefix = "RUNTIME RULES";
    const dynamicSuffix = "DYNAMIC CONTEXT";
    const payload = {
      model: model.id,
      system: [
        {
          type: "text",
          text: "You are Claude Code, Anthropic's official CLI for Claude.",
          cache_control: { type: "ephemeral" },
        },
        {
          type: "text",
          text: `${staticPrefix}\n\n${dynamicSuffix}`,
          cache_control: { type: "ephemeral" },
        },
      ],
      tools: [{ name: "Read", cache_control: { type: "ephemeral" } }],
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral" } }],
        },
      ],
    };

    const rewritten = splitAnthropicSystemPrompt(payload, model, staticPrefix) as {
      system: Array<Record<string, unknown>>;
    };
    expect(rewritten.system).toHaveLength(3);
    expect(rewritten.system[0]?.cache_control).toBeUndefined();
    expect(rewritten.system[1]).toMatchObject({ text: staticPrefix, cache_control: { type: "ephemeral" } });
    expect(rewritten.system[2]).toMatchObject({ text: dynamicSuffix, cache_control: { type: "ephemeral" } });
  });
});

describe("appendRequestTailNudge", () => {
  it("appends a tail user message on routes without mid-conversation system support", () => {
    const model = anthropicModel("claude-sonnet-4-6", {
      compat: { supportsMidConvoSystemMessages: false },
    }) as Model<Api>;
    const messages: Message[] = [
      { role: "user", content: "hello", timestamp: 100 },
    ];
    const next = appendRequestTailNudge(messages, model, "<no_output_recovery>retry</no_output_recovery>");
    expect(messages).toHaveLength(1);
    expect(next).toHaveLength(2);
    expect(next[1]).toMatchObject({
      role: "user",
      content: [{ type: "text", text: "<no_output_recovery>retry</no_output_recovery>" }],
    });
  });

  it("appends a tail system section when the route supports mid-conversation system messages", () => {
    const model = anthropicModel("claude-sonnet-4-6", {
      compat: { supportsMidConvoSystemMessages: true },
    }) as Model<Api>;
    const messages: Message[] = [
      { role: "user", content: "hello", timestamp: 100 },
    ];
    const next = appendRequestTailNudge(messages, model, "<progress_only_recovery/>");
    expect(next[1]).toMatchObject({
      role: "system",
      sections: { [RECOVERY_NUDGE_SECTION]: "<progress_only_recovery/>" },
    });
  });
});
