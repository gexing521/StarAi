import { describe, expect, it, vi } from "vitest";
import { createFauxCore, fauxAssistantMessage, normalizeContext, type Context, type ToolCall } from "@earendil-works/pi-ai";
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
  const stream: OneShotCompleteStream = (model, context, options) => {
    seen.push(structuredClone(context));
    return faux.streamSimple(model, normalizeContext(context), options);
  };
  const execute = vi.fn(async () => ({ text, isError: false }));
  const controller = new AbortController();
  const run = () => completeGroupEmployee(provider, base, "off", { stream, signal: controller.signal, execute, inputBudget });
  return { execute, controller, seen, run, stream };
}

describe("bounded group employee requests", () => {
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
    const f = script([batch(read("x".repeat(500)))], groupRequestCost(base) + 320);
    await expect(f.run()).rejects.toMatchObject({ errorCode: "CONTEXT_TOO_LARGE" });
    expect(f.execute).not.toHaveBeenCalled();
  });

  it("rejects truncated or overlarge batches without partial execution", async () => {
    for (const result of [fauxAssistantMessage([read("x")], { stopReason: "length" }),
      batch(...Array.from({ length: 17 }, (_, i) => read(String(i))))]) {
      const f = script([result]);
      await expect(f.run()).rejects.toThrow(/batch/);
      expect(f.execute).not.toHaveBeenCalled();
    }
  });

  it("caps rounds and calls separately and allows only a text answer afterward", async () => {
    for (const [rounds, count] of [[8, 1], [2, 8]]) {
      const f = script([...Array.from({ length: rounds }, (_, n) =>
        batch(...Array.from({ length: count }, (_, i) => read(`${n}-${i}`)))), answer()]);
      await f.run();
      expect(f.execute).toHaveBeenCalledTimes(rounds * count);
      expect(f.seen.at(-1)?.tools).toEqual([]);
    }
  });

  it("does not dispatch the rest of an aborted batch", async () => {
    const f = script([batch(read("1"), read("2"))]);
    f.execute.mockImplementationOnce(async () => { f.controller.abort(); return { text: "late", isError: false }; });
    await expect(f.run()).rejects.toMatchObject({ name: "AbortError" });
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(f.seen).toHaveLength(1);
  });
});
