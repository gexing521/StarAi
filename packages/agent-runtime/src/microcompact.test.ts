import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { describe, expect, it } from "vitest";
import { estimateContextTokens } from "./pi-runtime-estimates.js";
import { usageToPi } from "./agent-messages.js";
import {
  CompactionCircuitBreaker,
  MICROCOMPACT_CLEARED_PREFIX,
  microcompactMessages,
} from "./microcompact.js";

function assistantCall(id: string, name: string, args: Record<string, unknown>, ts: number): AgentMessage {
  return {
    role: "assistant",
    content: [{ type: "toolCall", id, name, arguments: args }],
    api: "anthropic-messages",
    provider: "starai-managed",
    model: "claude-sonnet-4-6",
    stopReason: "toolUse",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    timestamp: ts,
  } as AgentMessage;
}

function toolResult(id: string, name: string, text: string, ts: number, isError = false): AgentMessage {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: name,
    content: [{ type: "text", text }],
    isError,
    timestamp: ts,
  } as AgentMessage;
}

describe("microcompactMessages", () => {
  const big = "line content\n".repeat(300); // ~3.9 KB

  function buildHistory(): AgentMessage[] {
    const msgs: AgentMessage[] = [{ role: "user", content: "inspect codebase", timestamp: 1 }];
    const entries: Array<[string, string, Record<string, unknown>, string, boolean?]> = [
      ["c1", "Read", { path: "src/old.ts" }, big],
      ["c2", "Skill", { id: "deploy" }, big], // Protected: never cleared!
      ["c3", "Bash", { command: "pnpm test" }, big],
      ["c4", "Read", { path: "src/err.ts" }, big, true], // Error: never cleared!
      ["c5", "mcp_demo_query", { query: "orders" }, big],
      ["c6", "Read", { path: "src/recent1.ts" }, big],
      ["c7", "Read", { path: "src/recent2.ts" }, big],
    ];
    let ts = 10;
    for (const [id, name, args, text, isError] of entries) {
      msgs.push(assistantCall(id, name, args, ts++));
      msgs.push(toolResult(id, name, text, ts++, isError));
    }
    return msgs;
  }

  it("leaves a warm prefix intact below the pressure threshold", () => {
    const messages = buildHistory();
    const res = microcompactMessages(messages, {
      budget: { tokens: 75_000, hardLimit: 100_000 },
      lastProviderResponseAt: 10_000,
      now: 15_000,
      keepRecent: 2,
    });
    expect(res.clearedCount).toBe(0);
    expect(res.messages).toBe(messages);
  });

  it("does not trade a warm cache for a small result even near automatic compaction", () => {
    const messages = buildHistory();
    const res = microcompactMessages(messages, {
      budget: { tokens: 89_000, hardLimit: 100_000 },
      lastProviderResponseAt: 0, now: 56 * 60_000, useLongCache: true,
    });
    expect(res.messages).toBe(messages);
  });

  it("clears eligible old tool results under soft pressure while keeping Skill, errors, and recent results", () => {
    const messages = buildHistory();
    const res = microcompactMessages(messages, {
      budget: { tokens: 14_000, hardLimit: 16_000 },
      lastProviderResponseAt: 10_000,
      now: 15_000,
      keepRecent: 2,
    });
    expect(res.trigger).toBe("soft_pressure");
    expect(res.clearedCount).toBe(3); // c1 Read, c3 Bash, c5 mcp_demo_query
    expect(res.bytesFreed).toBeGreaterThan(9_000);

    const byId = new Map(
      res.messages
        .filter((m): m is AgentMessage & { toolCallId: string; content: Array<{ text: string }> } => m.role === "toolResult")
        .map((m) => [m.toolCallId, m.content[0]!.text]),
    );
    expect(byId.get("c1")).toContain(`${MICROCOMPACT_CLEARED_PREFIX}Read result (src/old.ts,`);
    expect(byId.get("c2")).toBe(big); // Skill preserved
    expect(byId.get("c3")).toContain(`${MICROCOMPACT_CLEARED_PREFIX}Bash result (pnpm test,`);
    expect(byId.get("c4")).toBe(big); // Error preserved
    expect(byId.get("c5")).toContain(`${MICROCOMPACT_CLEARED_PREFIX}mcp_demo_query result`);
    expect(byId.get("c6")).toBe(big); // Recent preserved
    expect(byId.get("c7")).toBe(big); // Recent preserved
  });

  it("keeps an entire unseen batch even with trailing system, user or failed assistant rows", () => {
    const messages = buildHistory();
    const unseen = Array.from({ length: 8 }, (_, i) => toolResult(`now-${i}`, "Read", big, 100 + i));
    const batch = assistantCall("now-0", "Read", {}, 99);
    if (batch.role !== "assistant") throw new Error("missing carrier");
    batch.content = unseen.map((_, i) => ({ type: "toolCall", id: `now-${i}`, name: "Read", arguments: { path: `${i}` } }));
    messages.push(batch, ...unseen, { role: "system", content: "", timestamp: 109 },
      { role: "user", content: "continue", timestamp: 110 }, { ...batch, content: [], stopReason: "error", timestamp: 111 });
    const res = microcompactMessages(messages, { budget: { tokens: 90_000, hardLimit: 100_000 }, lastProviderResponseAt: 0 });
    expect(res.clearedCount).toBeGreaterThan(0);
    for (const result of unseen) expect(res.messages).toContain(result);
  });

  it("discards usage measurements of a replaced prefix without changing the original history", () => {
    const messages = buildHistory();
    const carrier = messages.at(-2)!;
    if (carrier.role !== "assistant") throw new Error("missing usage carrier");
    carrier.usage = usageToPi({ inputTokens: 44_500, outputTokens: 10, totalTokens: 44_510 });
    const before = estimateContextTokens(messages);
    const res = microcompactMessages(messages, { budget: { tokens: before.tokens, hardLimit: 49_152 }, lastProviderResponseAt: 0 });
    expect(res.clearedCount).toBeGreaterThan(0);
    expect(estimateContextTokens(res.messages).tokens).toBeLessThan(20_000);
    expect(estimateContextTokens(messages)).toEqual(before);
    const reply = { ...carrier, timestamp: 120, usage: usageToPi({ inputTokens: 8888, outputTokens: 1, totalTokens: 8889 }) };
    expect(estimateContextTokens([...res.messages, reply]).tokens).toBe(8889);
  });

  it("triggers for free when prompt cache TTL has elapsed (cold_cache)", () => {
    const messages = buildHistory();
    const res = microcompactMessages(messages, {
      budget: { tokens: 20_000, hardLimit: 100_000 },
      lastProviderResponseAt: 0,
      now: 6 * 60 * 1000, // 6 min > 5 min short TTL
      useLongCache: false,
      keepRecent: 2,
    });
    expect(res.trigger).toBe("cold_cache");
    expect(res.clearedCount).toBe(3);
  });
});

describe("CompactionCircuitBreaker", () => {
  it("opens after 3 consecutive failures and resets on success", () => {
    const breaker = new CompactionCircuitBreaker();
    expect(breaker.isOpen()).toBe(false);
    expect(breaker.recordFailure()).toBe(false);
    expect(breaker.recordFailure()).toBe(false);
    expect(breaker.recordFailure()).toBe(true);
    expect(breaker.isOpen()).toBe(true);
    breaker.recordSuccess();
    expect(breaker.isOpen()).toBe(false);
    expect(breaker.failures).toBe(0);
  });
});
