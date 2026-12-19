import { describe, expect, it, vi } from "vitest";
import { createFauxCore, fauxAssistantMessage, normalizeContext, type Context, type ToolCall } from "@earendil-works/pi-ai";
import { genericModelConfig } from "./model-capabilities.js";
import { completeGroupEmployee, groupEmployeeTools, groupRequestCost } from "./group-employee.js";
import { completeOneShot, type OneShotCompleteStream } from "./one-shot-complete.js";
import type { RuntimeProviderConfig } from "./provider-binding.js";

const provider: RuntimeProviderConfig = {
  id: "fixture", name: "Fixture", modelId: "fixture-model", apiStyle: "responses",
  baseUrl: "https://example.invalid/v1", apiKey: "", authKind: "none",
  supportsReasoning: false, supportedThinkingLevels: ["off"],
};
const base: Context = {
  messages: [{ role: "user", content: "inspect", timestamp: 1 }], tools: groupEmployeeTools(["Read", "Write"]),
};
const read = (id: string): ToolCall => ({ type: "toolCall", name: "Read", id, arguments: { path: "a" } });
const batch = (...calls: ToolCall[]) => fauxAssistantMessage(calls, { stopReason: "toolUse" });
const answer = () => fauxAssistantMessage([{ type: "text", text: "done" }]);
function script(responses: ReturnType<typeof fauxAssistantMessage>[], inputBudget = 12000, text = "ok") {
  const faux = createFauxCore({ api: "openai-responses", provider: provider.id });
  faux.setResponses(responses);
  const seen: Context[] = [];
  const limits: Array<number | undefined> = [];
  const stream: OneShotCompleteStream = (model, context, options) => {
    seen.push(structuredClone(context));
    limits.push(options?.maxTokens);
    return faux.streamSimple(model, normalizeContext(context), options);
  };
  const execute = vi.fn(async () => ({ text, isError: false }));
  const controller = new AbortController();
  const run = () => completeGroupEmployee(provider, base, "off", { stream, signal: controller.signal, execute, inputBudget });
  return { execute, controller, seen, limits, run, stream };
}

describe("bounded group employee requests", () => {
  it("keeps public summaries across tool exchanges but drops an interrupted draft on recovery", async () => {
    const cut = fauxAssistantMessage([{ type: "text", text: "partial" }], { stopReason: "length" });
    const f = script([batch(read("ok")), cut, answer()]);
    const notes = ["Inspecting files.", "Abandoned.", "Verified."];
    const updates: string[] = [];
    const result = await completeGroupEmployee(provider, base, "off", {
      inputBudget: 12000, signal: f.controller.signal, execute: f.execute,
      onThinking: summary => updates.push(summary),
      stream: (model, ctx, options) => {
        options?.onProviderStreamEvent?.({ type: "response.reasoning_summary_text.delta", output_index: 0,
          summary_index: 0, delta: notes.shift() }, model);
        return f.stream(model, ctx, options);
      },
    });
    expect(result.text).toBe("done");
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(updates).toContain("Inspecting files.\n\nAbandoned.");
    expect(updates.at(-1)).toBe("Inspecting files.\n\nVerified.");
    expect(JSON.stringify(f.seen)).not.toContain("Inspecting files.");
  });

  it("never presents a tool to one-shot callers, even with a reused context", async () => {
    const { stream, seen } = script([answer()]);
    await completeOneShot(provider, base, "off", { stream });
    expect(seen[0]?.tools).toEqual([]);
    expect(base.tools).toHaveLength(2);
  });

  it("rejects out-of-scope tools, forged options, malformed arguments and repeated ids", async () => {
    const f = script([batch(read("a")), batch(read("a"), { ...read("b"), name: "Bash" },
      { ...read("c"), arguments: { path: "a", permissionScope: "auto" } },
      { ...read("d"), arguments: { path: "a", offset: -1 } }), answer()]);
    await f.run();
    expect(f.execute).toHaveBeenCalledTimes(1);
    const results = f.seen.at(-1)?.messages.slice(-4);
    expect(results?.every(m => m.role === "toolResult" && m.isError)).toBe(true);
  });

  it("settles a terminal policy reply without another provider call or dispatching the rest of the batch", async () => {
    const f = script([batch(read("one"), read("two")), answer()]);
    const execute = vi.fn(async () => ({ text: "Pass to the editor.", isError: true, finishTurn: true }));
    const result = await completeGroupEmployee(provider, base, "off", {
      signal: f.controller.signal, inputBudget: 12000, execute, stream: f.stream,
    });
    expect(result.text).toBe("Pass to the editor.");
    expect(result.usage?.totalTokens).toBeGreaterThan(0);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(f.seen).toHaveLength(1);
  });

  it("drops old pairs and bounds large results while retaining the request and aggregate usage", async () => {
    const f = script([batch(read("one")), batch(read("two")), answer()], 900, "文".repeat(9000));
    const result = await f.run();
    expect(result.text).toBe("done");
    expect(result.usage?.totalTokens).toBeGreaterThan(0);
    expect(f.seen.every(ctx => groupRequestCost(ctx) <= 900 && ctx.messages[0]?.content === "inspect")).toBe(true);
    expect(f.seen.at(-1)?.messages.map(m => m.role)).toEqual(["user", "assistant", "toolResult"]);
    expect(JSON.stringify(f.seen.at(-1)?.messages.at(-1))).toContain("truncated");
  });

  it("rejects an unreturnable exchange before invoking the executor", async () => {
    const tooLarge = batch(read("x".repeat(500)));
    const f = script([tooLarge, tooLarge], groupRequestCost(base) + 320);
    await expect(f.run()).rejects.toMatchObject({ errorCode: "GROUP_TOOL_CONTEXT" });
    expect(f.execute).not.toHaveBeenCalled();
  });

  it("raises the reasoning budget but respects smaller model and caller limits", async () => {
    for (const [level, modelLimit, callerLimit, expected] of [
      ["high", 65536, undefined, 16384], ["xhigh", 65536, undefined, 32768],
      ["max", 6000, undefined, 6000], ["high", 65536, 1024, 1024],
    ] as const) {
      const f = script([answer()]);
      const modelConfig = { ...genericModelConfig(provider.modelId, provider.baseUrl), maxTokens: modelLimit };
      await completeGroupEmployee({ ...provider, modelConfig }, base, level, { stream: f.stream,
        signal: f.controller.signal, inputBudget: 12000, execute: f.execute, maxOutputTokens: callerLimit });
      expect(f.limits).toEqual([expected]);
    }
  });

  it("recovers a broken stream after a write and rejects its replay under a fresh call id", async () => {
    const write = { ...read("w"), name: "Write", arguments: { path: "a", content: "ok" } };
    const f = script([batch(write), fauxAssistantMessage([], { stopReason: "error", errorMessage: "stream interrupted" }),
      batch({ ...write, id: "new" }), answer()]);
    expect((await f.run()).text).toBe("done");
    expect(f.seen[2]?.messages.filter(m => m.role === "toolResult")).toHaveLength(1);
    expect(f.seen[2]?.systemPrompt).toBe(f.seen[0]?.systemPrompt);
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.seen[3]?.messages.filter(m => m.role === "toolResult").at(-1)).toMatchObject({ role: "toolResult", isError: true });
  });

  it("counts reported usage exactly once across a failed stream and recovery", async () => {
    const broken = fauxAssistantMessage([], { stopReason: "error", errorMessage: "stream interrupted" });
    const f = script([batch(read("first")), broken, answer()]);
    const totals: number[] = [];
    const result = await completeGroupEmployee(provider, base, "off", {
      stream: f.stream, signal: f.controller.signal, inputBudget: 12000, execute: f.execute,
      onUsage: usage => totals.push(usage.totalTokens ?? 0),
    });
    expect(totals).toHaveLength(3);
    expect(totals[1]).toBeGreaterThan(0);
    expect(result.usage?.totalTokens).toBe(totals.reduce((sum, value) => sum + value, 0));
  });

  it("honors cancellation at the recovery boundary without a new request", async () => {
    const f = script([batch(read("first")), fauxAssistantMessage([read("cut")], { stopReason: "length" }), answer()]);
    await expect(completeGroupEmployee(provider, base, "off", {
      stream: f.stream, signal: f.controller.signal, inputBudget: 12000, execute: f.execute,
      onText: text => { if (!text) f.controller.abort(); },
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(f.seen).toHaveLength(2);
    expect(f.execute).toHaveBeenCalledTimes(1);
  });

  it("resumes a cut request from its receipt without replaying a write or running partial arguments", async () => {
    const write = { ...read("w"), name: "Write", arguments: { path: "a", content: "ok" } };
    const f = script([batch(write), fauxAssistantMessage([read("cut")], { stopReason: "length" }), answer()]);
    expect((await f.run()).text).toBe("done");
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.limits[0]).toBeGreaterThan(4096);
    expect(f.seen[2]?.messages).toEqual(expect.arrayContaining([expect.objectContaining({ role: "user", content: expect.stringMatching(/smaller/) })]));
    expect(f.seen[2]?.systemPrompt).toBe(f.seen[1]?.systemPrompt);
    expect(JSON.stringify(f.seen[2])).not.toContain('"id":"cut"');
  });

  it("never accepts a cut answer and bounds recovery even with no text", async () => {
    for (const parts of [[], [read("partial")], [{ type: "text" as const, text: "unfinished" }]]) {
      const cut = fauxAssistantMessage(parts, { stopReason: "length" });
      const f = script([cut, cut]);
      await expect(f.run()).rejects.toMatchObject({ errorCode: "GROUP_OUTPUT_LIMIT" });
      expect(f.seen).toHaveLength(2);
      expect(f.execute).not.toHaveBeenCalled();
    }
  });

  it("replans an oversized batch before any execution, retaining only the smaller replacement", async () => {
    const oversized = batch(read("first"), { ...read("big"), name: "Write", arguments: { path: "a", content: "文".repeat(30000) } });
    const f = script([oversized, batch(read("small")), answer()]);
    await f.run();
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.seen.every(ctx => groupRequestCost(ctx) <= 12000)).toBe(true);
    expect(JSON.stringify(f.seen)).not.toContain("文");
  });

  it("compacts the employee's history on tool growth without restarting the task", async () => {
    const long = { ...base, messages: [{ role: "user" as const, content: "x".repeat(12500) + " inspect", timestamp: 1 }] };
    const f = script([batch(read("latest")), answer()], 6000, "result".repeat(900));
    const compactHistory = vi.fn(() => base);
    await completeGroupEmployee(provider, long, "off", { inputBudget: 6000, execute: f.execute,
      stream: f.stream, signal: f.controller.signal, compactHistory });
    expect(compactHistory).toHaveBeenCalledTimes(1);
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.seen[1]?.messages[0]?.content).toBe("inspect");
    expect(f.seen[1]?.messages.at(-1)).toMatchObject({ role: "toolResult", toolCallId: "latest" });
    expect(f.seen.every(ctx => groupRequestCost(ctx) <= 6000)).toBe(true);
  });

  it("executes a complete batch larger than 32 calls when its receipts fit", async () => {
    const f = script([batch(...Array.from({ length: 40 }, (_, i) => read(String(i)))), answer()]);
    expect((await f.run()).text).toBe("done");
    expect(f.execute).toHaveBeenCalledTimes(40);
    expect(f.seen.at(-1)?.messages.filter(m => m.role === "toolResult")).toHaveLength(40);
  });

  it("continues beyond 16 rounds and compacts prior receipts without orphaning calls", async () => {
    const f = script([...Array.from({ length: 36 }, (_, n) => batch(read(String(n)))), answer()], 6000, "x".repeat(1200));
    expect((await f.run()).text).toBe("done");
    expect(f.execute).toHaveBeenCalledTimes(36);
    expect(f.seen.every(ctx => ctx.tools?.length && groupRequestCost(ctx) <= 6000)).toBe(true);
    expect(f.seen.some(ctx => ctx.messages.some(m => m.role === "user" && typeof m.content === "string" && m.content.includes("Earlier tool activity")))).toBe(true);
    expect(f.seen.every(ctx => ctx.systemPrompt === f.seen[0]?.systemPrompt)).toBe(true);
    for (const ctx of f.seen.slice(1)) {
      const ids = ctx.messages.flatMap(m => m.role === "assistant" ? m.content.flatMap(c => c.type === "toolCall" ? [c.id] : []) : []);
      expect(ctx.messages.flatMap(m => m.role === "toolResult" ? [m.toolCallId] : [])).toEqual(ids);
    }
  });

  it("keeps the mutation guard after the original write receipt leaves the recent window", async () => {
    const write = { ...read("first"), name: "Write", arguments: { path: "a", content: "once" } };
    const f = script([batch(write), ...Array.from({ length: 8 }, (_, n) => batch(read(`check-${n}`))),
      batch({ ...write, id: "replay" }), answer()], 3000, "x".repeat(1800));
    await f.run();
    expect(JSON.stringify(f.seen.at(-2)?.messages)).toContain("Write:ok");
    expect(f.seen.at(-2)?.systemPrompt).toBe(f.seen[0]?.systemPrompt);
    expect(f.seen.at(-2)?.messages.some(m => m.role === "toolResult" && m.toolCallId === "first")).toBe(false);
    expect(f.execute).toHaveBeenCalledTimes(9);
    expect(f.seen.at(-1)?.messages.filter(m => m.role === "toolResult").at(-1)).toMatchObject({ role: "toolResult", toolCallId: "replay", isError: true });
  });

  it("does not dispatch the rest of an aborted batch", async () => {
    const f = script([batch(read("1"), read("2"))]);
    f.execute.mockImplementationOnce(async () => { f.controller.abort(); return { text: "late", isError: false }; });
    await expect(f.run()).rejects.toMatchObject({ name: "AbortError" });
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.seen).toHaveLength(1);
  });

  it("recovers from multiple stream drops across separate tool steps and empty post-tool completion", async () => {
    const drop = fauxAssistantMessage([], { stopReason: "error", errorMessage: "stream interrupted" });
    const empty = fauxAssistantMessage([{ type: "text", text: "   " }]);
    const f = script([
      batch(read("step-1")),
      drop,
      batch(read("step-2")),
      drop,
      empty,
      answer(),
    ]);
    const recoveries: string[] = [];
    const result = await completeGroupEmployee(provider, base, "off", {
      stream: f.stream,
      signal: f.controller.signal,
      inputBudget: 12000,
      execute: f.execute,
      onRecovery: (info) => recoveries.push(info.code),
    });
    expect(result.text).toBe("done");
    expect(f.execute).toHaveBeenCalledTimes(2);
    expect(recoveries).toHaveLength(2);
  });

  it("intercepts structured protocol tools locally without invoking the host executor", async () => {
    const f = script([
      batch(
        { type: "toolCall", name: "GroupHandoff", id: "h1", arguments: { targetId: "dev-1", summary: "Ready for build" } },
      ),
      answer(),
    ]);
    const { groupProtocolTools } = await import("./group-employee.js");
    const result = await completeGroupEmployee(provider, base, "off", {
      stream: f.stream,
      signal: f.controller.signal,
      inputBudget: 12000,
      execute: f.execute,
      protocolTools: groupProtocolTools({ handoff: true, askUser: true, taskPlan: true }),
    });
    expect(result.text).toBe("done");
    expect(result.protocolSignals?.handoff).toEqual({ targetId: "dev-1", summary: "Ready for build" });
    expect(f.execute).not.toHaveBeenCalled();
  });
});
