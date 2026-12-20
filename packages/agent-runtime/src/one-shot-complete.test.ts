import { describe, expect, it, vi } from "vitest";
import { Type } from "typebox";
import {
  createAssistantMessageEventStream, createFauxCore, fauxAssistantMessage, normalizeContext, type TextContent,
} from "@earendil-works/pi-ai";
import { completeOneShot, requestCompletion } from "./one-shot-complete.js";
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

describe("one-shot JSON transport", () => {
  const flash = { ...provider, id: "starai-managed-flash", modelId: "deepseek-v4.1-flash", apiStyle: "chat_completions" };
  const ask = { messages: [{ role: "user" as const, content: "Return JSON", timestamp: 1 }] };

  it("adds response_format to the actual chat body only on opt-in and keeps session affinity", async () => {
    const bodies: unknown[] = [];
    const chunk = { id: "reply", model: flash.modelId, choices: [{ index: 0, delta: { role: "assistant", content: "{}" }, finish_reason: "stop" }] };
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(await new Request(input, init).json());
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    });
    try {
      const options = { sessionId: "group-router", maxTransientRetries: 0, maxRateLimitRetries: 0 };
      const result = await completeOneShot(flash, ask, "off", { ...options, jsonObject: true });
      expect(result.text).toBe("{}");
      await completeOneShot(flash, ask, "off", options);
      expect(bodies).toHaveLength(2);
      expect(bodies[0]).toMatchObject({ model: flash.modelId, prompt_cache_key: "group-router", response_format: { type: "json_object" } });
      expect(bodies[0]).not.toHaveProperty("tools");
      expect(bodies[1]).not.toHaveProperty("response_format");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the caller's bounded pre-stream retry policy and JSON mode on retry", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(await new Request(input, init).json());
      return new Response(JSON.stringify({ error: { message: "503 Service Unavailable" } }), {
        status: 503, headers: { "content-type": "application/json" },
      });
    });
    try {
      await expect(completeOneShot(flash, ask, "off", {
        jsonObject: true, maxTransientRetries: 1, retrySleep: async () => undefined,
      })).rejects.toThrow();
      expect(bodies).toHaveLength(2);
      for (const body of bodies) expect(body).toMatchObject({ response_format: { type: "json_object" } });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not add chat JSON mode to Responses or tool-bearing employee requests", async () => {
    const tool = { name: "Lookup", description: "Look up an item", parameters: Type.Object({}) };
    for (const api of ["openai-responses", "openai-completions"] as const) {
      const faux = createFauxCore({ api, provider: flash.id });
      faux.setResponses([fauxAssistantMessage([{ type: "text", text: "ok" }])]);
      let payload: unknown;
      const chat = api === "openai-completions";
      await requestCompletion(chat ? flash : { ...flash, apiStyle: "responses" },
        chat ? { ...ask, tools: [tool] } : ask, "off", {
          jsonObject: true,
          stream: (model, context, options) => {
            payload = options?.onPayload?.({ model: model.id }, model);
            return faux.streamSimple(model, normalizeContext(context), options);
          },
        });
      expect((await payload) ?? {}).not.toHaveProperty("response_format");
    }
  });
});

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
