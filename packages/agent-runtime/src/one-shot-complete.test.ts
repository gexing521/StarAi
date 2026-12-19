import { describe, expect, it } from "vitest";
import {
  createAssistantMessageEventStream, createFauxCore, fauxAssistantMessage, normalizeContext, type TextContent,
} from "@earendil-works/pi-ai";
import { completeOneShot } from "./one-shot-complete.js";
import type { RuntimeProviderConfig } from "./provider-binding.js";

const provider: RuntimeProviderConfig = {
  id: "fixture", name: "Fixture", modelId: "fixture-model", apiStyle: "responses",
  baseUrl: "https://example.invalid/v1", apiKey: "", authKind: "none",
  supportsReasoning: false, supportedThinkingLevels: ["off"],
};
const commentary: TextContent = {
  type: "text", text: "I have the result.\n",
  textSignature: JSON.stringify({ v: 1, id: "msg_progress", phase: "commentary" }),
};

function completeWithText(...content: TextContent[]) {
  const faux = createFauxCore({ api: "openai-responses", provider: provider.id });
  faux.setResponses([fauxAssistantMessage(content)]);
  return completeOneShot(provider, { messages: [{ role: "user", content: "What is 6 × 7?", timestamp: 1 }] }, "off", {
    stream: (model, context, options) => faux.streamSimple(model, normalizeContext(context), options),
  });
}

describe("completeOneShot Responses answers", () => {
  it("does not trust generic compatible reasoning fields, even for a Claude-named model", async () => {
    const faux = createFauxCore({ api: "openai-completions", provider: provider.id });
    faux.setResponses([fauxAssistantMessage([{ type: "text", text: "Answer" }])]);
    const updates: string[] = [];
    await completeOneShot({ ...provider, apiStyle: "chat_completions", modelId: "claude-opus-5-5" },
      { messages: [{ role: "user", content: "Check", timestamp: 1 }] }, "off", {
        onThinking: text => updates.push(text),
        stream: (model, context, options) => {
          options?.onProviderStreamEvent?.({ choices: [{ delta: { reasoning_content: "private", reasoning_details: [
            { type: "reasoning.text", text: "private" }, { type: "reasoning.encrypted", data: "opaque" },
            { type: "reasoning.summary", summary: "Public." },
          ] } }] }, model);
          return faux.streamSimple(model, normalizeContext(context), options);
        },
      });
    expect(updates).toEqual(["Public."]);
  });

  it("streams only explicit Responses summaries, never raw reasoning, encrypted replay or the answer", async () => {
    const faux = createFauxCore({ api: "openai-responses", provider: provider.id });
    faux.setResponses([fauxAssistantMessage([{ type: "thinking", thinking: "not a summary", thinkingSignature: "opaque" },
      { type: "text", text: "Answer" }])]);
    const updates: string[] = [];
    const result = await completeOneShot(provider, { messages: [{ role: "user", content: "Check", timestamp: 1 }] }, "off", {
      onThinking: text => updates.push(text),
      stream: (model, context, options) => {
        for (const event of [
          { type: "response.reasoning_text.delta", delta: "private" },
          { type: "response.reasoning_summary_text.delta", output_index: 0, summary_index: 0, delta: "Check" },
          { type: "response.reasoning_summary_text.delta", output_index: 0, summary_index: 0, delta: " inputs." },
          { type: "response.output_item.done", output_index: 0, item: { type: "reasoning", encrypted_content: "opaque",
            summary: [{ type: "summary_text", text: "Checked inputs." }] } },
        ]) options?.onProviderStreamEvent?.(event, model);
        return faux.streamSimple(model, normalizeContext(context), options);
      },
    });
    expect(updates).toEqual(["Check", "Check inputs.", "Checked inputs."]);
    expect(result.text).toBe("Answer");
  });

  it("returns the final answer without its preceding commentary", async () => {
    const result = await completeWithText(commentary, {
      type: "text", text: "42",
      textSignature: JSON.stringify({ v: 1, id: "msg_answer", phase: "final_answer" }),
    });
    expect(result.text).toBe("42");
  });

  it("rejects commentary alone as an empty completion", async () => {
    await expect(completeWithText(commentary)).rejects.toMatchObject({
      errorCode: "EMPTY_COMPLETION", message: "The model returned no text.",
    });
  });
});

describe("completeOneShot silent connections", () => {
  const ask = { messages: [{ role: "user" as const, content: "What is 6 × 7?", timestamp: 1 }] };

  it("retries an attempt that sends nothing instead of waiting forever", async () => {
    const faux = createFauxCore({ api: "openai-responses", provider: provider.id });
    faux.setResponses([fauxAssistantMessage([{ type: "text", text: "42" }])]);
    let attempts = 0;
    const aborted: boolean[] = [];
    const result = await completeOneShot(provider, ask, "off", {
      idleTimeoutMs: 20,
      retrySleep: async () => undefined,
      stream: (model, context, options) => {
        attempts += 1;
        if (attempts > 1) return faux.streamSimple(model, normalizeContext(context), options);
        // The first connection never answers; the watchdog must cancel it.
        options?.signal?.addEventListener("abort", () => aborted.push(true));
        return createAssistantMessageEventStream();
      },
    });
    expect(result.text).toBe("42");
    expect(attempts).toBe(2);
    expect(aborted).toEqual([true]);
  });

  it("fails as a retriable stream error when every attempt stays silent", async () => {
    await expect(completeOneShot(provider, ask, "off", {
      idleTimeoutMs: 20,
      retrySleep: async () => undefined,
      stream: () => createAssistantMessageEventStream(),
    })).rejects.toMatchObject({ data: { retriable: true } });
  });

  it("reports onRetry, respects maxTransientRetries, and normalizes mid-stream drops with requestId", async () => {
    const reqId = "20261219084500123456789AbCdEfGhIjKlMnOp";
    const retries: number[] = [];
    let attempts = 0;
    await expect(completeOneShot(provider, ask, "off", {
      maxTransientRetries: 2,
      retrySleep: async () => undefined,
      onRetry: (info) => retries.push(info.attempt),
      stream: () => {
        attempts += 1;
        const s = createAssistantMessageEventStream();
        queueMicrotask(() => {
          const msg = fauxAssistantMessage([], { stopReason: "error", errorMessage: `upstream dropped Request ID: ${reqId}` });
          if (attempts >= 3) {
            s.push({ type: "start", partial: { ...msg, stopReason: "stop" } });
          }
          s.push({ type: "error", reason: "error", error: msg });
          s.end(msg);
        });
        return s;
      },
    })).rejects.toMatchObject({
      errorCode: "STREAM_FAILED",
      data: { retriable: true, phase: "stream", requestId: reqId, attempts: 3 },
    });
    expect(retries).toEqual([1, 2]);
    expect(attempts).toBe(3);
  });
});
