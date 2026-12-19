import { createAssistantMessageEventStream, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { buildProviderModel } from "./provider-binding.js";
import { withStreamIdleAttempt } from "./provider-retry.js";

const model = buildProviderModel({
  id: "fixture", name: "Fixture", modelId: "fixture-model", apiStyle: "anthropic_messages",
  baseUrl: "https://example.invalid", apiKey: "", authKind: "none",
  supportsReasoning: false, supportedThinkingLevels: ["off"],
});

describe("provider wire activity", () => {
  it("counts SSE comment heartbeats before SDK filtering, then times out real silence", async () => {
    vi.useFakeTimers();
    try {
      let wire!: ReadableStreamDefaultController<Uint8Array>;
      const response = new Response(new ReadableStream<Uint8Array>({ start(controller) { wire = controller; } }), {
        headers: { "Content-Type": "text/event-stream; charset=utf-8", "x-test": "present" },
      });
      const inner = createAssistantMessageEventStream();
      let attempt!: SimpleStreamOptions;
      const output = withStreamIdleAttempt(model, { fetch: async () => response }, 180_000, options => {
        attempt = options;
        return inner;
      });
      const received = await attempt.fetch!("https://example.invalid/stream");
      expect(received.headers.get("x-test")).toBe("present");
      const reader = received.body!.getReader();
      const bytes = new TextEncoder().encode(": PING\n\n");
      for (let i = 0; i < 13; ++i) {
        await vi.advanceTimersByTimeAsync(15_000);
        expect(attempt.signal?.aborted).toBe(false);
        wire.enqueue(bytes);
        expect((await reader.read()).value).toEqual(bytes);
      }
      await vi.advanceTimersByTimeAsync(179_999);
      expect(attempt.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(attempt.signal?.aborted).toBe(true);
      expect((await output.result()).errorMessage).toContain("stream stalled");
      await reader.cancel();
    } finally {
      vi.useRealTimers();
    }
  });
});

it("streams a Claude summary after a long ping-only interval using the actual adapter", async () => {
  const { completeOneShot } = await import("./one-shot-complete.js");
  const { getBuiltinModel } = await import("@earendil-works/pi-ai/providers/all");
  const { modelConfigFromPi } = await import("./model-capabilities.js");
  const builtin = getBuiltinModel("anthropic", "claude-opus-5");
  if (!builtin) throw new Error("Missing Claude fixture");
  const events: string[] = [];
  let wire!: ReadableStreamDefaultController<Uint8Array>;
  const encoder = new TextEncoder();
  const send = (event: { type: string; [key: string]: unknown }) =>
    wire.enqueue(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
  const fetch = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start(controller) { wire = controller; } }),
    { headers: { "content-type": "text/event-stream" } }));
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetch);
  try {
    const result = completeOneShot({ id: "fixture", name: "Fixture", modelId: builtin.id, apiStyle: "anthropic_messages",
      baseUrl: "https://example.invalid", apiKey: "fixture", supportsReasoning: true, supportedThinkingLevels: ["off", "high"],
      modelConfig: modelConfigFromPi(builtin) }, { messages: [{ role: "user", content: "check", timestamp: 1 }] }, "high", {
      idleTimeoutMs: 180_000, onThinking: summary => events.push(summary),
    });
    await vi.advanceTimersByTimeAsync(0);
    send({ type: "message_start", message: { id: "msg", role: "assistant", content: [], usage: { input_tokens: 1, output_tokens: 1 } } });
    for (let i = 0; i < 14; ++i) {
      await vi.advanceTimersByTimeAsync(15_000);
      wire.enqueue(encoder.encode(": PING\n\n"));
      send({ type: "ping" });
    }
    expect(events).toEqual([]);
    send({ type: "content_block_start", index: 0, content_block: { type: "redacted_thinking", data: "opaque" } });
    send({ type: "content_block_stop", index: 0 });
    send({ type: "content_block_start", index: 1, content_block: { type: "thinking", thinking: "" } });
    send({ type: "content_block_delta", index: 1, delta: { type: "thinking_delta", thinking: "Reviewing files." } });
    send({ type: "content_block_delta", index: 1, delta: { type: "signature_delta", signature: "opaque" } });
    send({ type: "content_block_stop", index: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual(["Reviewing files."]);
    send({ type: "content_block_start", index: 2, content_block: { type: "text", text: "" } });
    send({ type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "Answer" } });
    send({ type: "content_block_stop", index: 2 });
    send({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 20 } });
    send({ type: "message_stop" });
    wire.close();
    expect((await result).text).toBe("Answer");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("the managed Claude chat route survives relay comments and publishes only mapped summary text", async () => {
  const { completeOneShot } = await import("./one-shot-complete.js");
  const events: string[] = [];
  let wire!: ReadableStreamDefaultController<Uint8Array>;
  const encoder = new TextEncoder();
  const send = (delta: Record<string, string>, finish_reason: string | null = null) => {
    const chunk = { id: "reply", model: "claude-opus-5-5", choices: [{ index: 0, delta, finish_reason }] };
    wire.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
  };
  const fetch = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({ start(controller) { wire = controller; } }),
    { headers: { "content-type": "text/event-stream" } }));
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetch);
  try {
    const result = completeOneShot({ id: "starai-managed-test", name: "Fixture", vendorKey: "custom", modelId: "claude-opus-5-5",
      apiStyle: "chat_completions", baseUrl: "http://127.0.0.1:12345/v1", apiKey: "fixture", supportsReasoning: true,
      supportedThinkingLevels: ["off", "high"] }, { messages: [{ role: "user", content: "check", timestamp: 1 }] }, "high", {
      idleTimeoutMs: 180_000, onThinking: summary => events.push(summary),
    });
    await vi.advanceTimersByTimeAsync(1795);
    send({ role: "assistant", content: "" });
    for (let i = 0; i < 13; i++) {
      await vi.advanceTimersByTimeAsync(15_000);
      wire.enqueue(encoder.encode(": PING\n\n"));
    }
    send({ reasoning_text: "private" });
    send({ reasoning_content: "Checking inputs." });
    send({ content: "Answer" });
    send({}, "stop");
    wire.enqueue(encoder.encode("data: [DONE]\n\n"));
    wire.close();
    expect((await result).text).toBe("Answer");
    expect(events).toEqual(["Checking inputs."]);
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
