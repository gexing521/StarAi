import { createAssistantMessageEventStream, type AssistantMessage, type ToolCall } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { StreamingToolExecutor } from "./streaming-tool-executor.js";

function fakeMessage(stopReason: AssistantMessage["stopReason"], toolCalls: ToolCall[]): AssistantMessage {
  return {
    role: "assistant",
    content: toolCalls,
    api: "anthropic-messages",
    provider: "starai-managed",
    model: "claude-sonnet-4-6",
    stopReason,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    timestamp: Date.now(),
  };
}

describe("StreamingToolExecutor", () => {
  it("speculatively launches Read/Grep during streaming and stops after a mutating tool", async () => {
    const executor = new StreamingToolExecutor<{ ok: boolean; path: string }>();
    const inner = createAssistantMessageEventStream();
    const launched: string[] = [];

    const read1: ToolCall = { type: "toolCall", id: "r1", name: "Read", arguments: { path: "a.ts" } };
    const grep1: ToolCall = { type: "toolCall", id: "g1", name: "Grep", arguments: { pattern: "foo" } };
    const write1: ToolCall = { type: "toolCall", id: "w1", name: "Write", arguments: { path: "a.ts", content: "x" } };
    const readAfterWrite: ToolCall = { type: "toolCall", id: "r2", name: "Read", arguments: { path: "a.ts" } };

    const wrapped = executor.wrapStream(inner, {
      normalizeArgs: (_name, args) => args,
      canSpeculate: () => true,
      execute: async (tc) => {
        launched.push(tc.id);
        return { ok: true, path: String((tc.arguments as { path?: string }).path ?? "grep") };
      },
    });

    const msg = fakeMessage("toolUse", [read1, grep1, write1, readAfterWrite]);
    inner.push({ type: "start", partial: msg });
    inner.push({ type: "toolcall_end", contentIndex: 0, toolCall: read1, partial: msg });
    inner.push({ type: "toolcall_end", contentIndex: 1, toolCall: grep1, partial: msg });
    inner.push({ type: "toolcall_end", contentIndex: 2, toolCall: write1, partial: msg });
    inner.push({ type: "toolcall_end", contentIndex: 3, toolCall: readAfterWrite, partial: msg });
    inner.push({ type: "done", reason: "toolUse", message: msg });
    inner.end(msg);

    for await (const _event of wrapped) {
      // drain stream
    }

    // Read & Grep ahead of Write ran speculatively; Read after Write did NOT!
    expect(launched).toEqual(["r1", "g1"]);
    await expect(executor.consume("r1", "Read", { path: "a.ts" })).resolves.toEqual({ ok: true, path: "a.ts" });
    await expect(executor.consume("g1", "Grep", { pattern: "foo" })).resolves.toEqual({ ok: true, path: "grep" });
    expect(executor.consume("r2", "Read", { path: "a.ts" })).toBeUndefined();
  });

  it("aborts and discards all speculative reads if the stream terminates with length truncation", async () => {
    const executor = new StreamingToolExecutor<string>();
    const inner = createAssistantMessageEventStream();
    const aborted = vi.fn();

    const read1: ToolCall = { type: "toolCall", id: "r1", name: "Read", arguments: { path: "a.ts" } };
    const wrapped = executor.wrapStream(inner, {
      normalizeArgs: (_name, args) => args,
      canSpeculate: () => true,
      execute: (_tc, _args, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted();
            reject(new Error("aborted"));
          });
        }),
    });

    const msg = fakeMessage("length", [read1]);
    inner.push({ type: "start", partial: msg });
    inner.push({ type: "toolcall_end", contentIndex: 0, toolCall: read1, partial: msg });
    inner.push({ type: "done", reason: "length", message: msg });
    inner.end(msg);

    for await (const _event of wrapped) {
      // drain
    }

    expect(aborted).toHaveBeenCalledOnce();
    expect(executor.size).toBe(0);
    expect(executor.consume("r1", "Read", { path: "a.ts" })).toBeUndefined();
  });
});
