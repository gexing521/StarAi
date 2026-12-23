import { expect, it } from "vitest";
import { normalizeContext, type Model, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-responses";
import { supportsPersistentReasoning } from "@pi-desktop/shared";
import { PersistentTurn } from "./persistent-turn.js";

const model: Model<"openai-responses"> = {
  id: "gpt-6.3-astra", name: "Astra", api: "openai-responses", provider: "starai-managed-fixture",
  baseUrl: "https://relay.invalid/v1", reasoning: true, input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 8192,
};

it("only enables managed Astra or an explicit Responses binding", () => {
  expect(supportsPersistentReasoning({ id: model.provider, apiStyle: "chat_completions" }, model.id)).toBe(true);
  expect(supportsPersistentReasoning({ id: "custom", apiStyle: "responses" }, model.id)).toBe(true);
  expect(supportsPersistentReasoning({ id: "custom", apiStyle: "chat_completions" }, model.id)).toBe(false);
  expect(supportsPersistentReasoning({ id: model.provider }, "gpt-6.2-astra")).toBe(false);
});

it("replays full ordered output on the real Responses adapter with no fixed effort or priority", async () => {
  const output = [
    { type: "reasoning_deadline", id: "rd_1", deadline: "2099-01-01T00:00:00Z", reason: "activated" },
    { type: "current_time_reminder", id: "ctr_1", current_time: "2098-12-31T00:00:00Z" },
    { type: "reasoning", id: "rs_1", encrypted_content: "fixture", summary: [] },
    { type: "clock_call", id: "cc_1", call_id: "call_1" },
    { type: "clock_call_output", id: "cco_1", call_id: "call_1", output: "2098-12-31T00:01:00Z" },
    { type: "function_call", id: "fc_2", call_id: "call_2", name: "check", arguments: "{}", status: "completed" },
  ];
  const bodies: Record<string, unknown>[] = [];
  const options: SimpleStreamOptions = {
    apiKey: "fixture", reasoning: "high", serviceTier: "priority",
    fetch: async (_, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      const items = bodies.length === 1 ? output : [];
      const events: unknown[] = items.flatMap((item, output_index) => ["added", "done"].map((kind) =>
        ({ type: `response.output_item.${kind}`, item, output_index })));
      events.push({ type: "response.completed", response: { id: "resp_1", status: "completed", output: items } });
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
        { headers: { "Content-Type": "text/event-stream" } });
    },
  };
  const turn = new PersistentTurn();
  const context = normalizeContext({ messages: [{ role: "user", content: "start", timestamp: 1 }] });
  const result = await streamSimple(model, context, turn.options(options)).result();
  expect(result.stopReason).toBe("toolUse");
  context.messages.push(result, { role: "toolResult", toolName: "check", toolCallId: "call_2|fc_2",
    content: [{ type: "text", text: "ok" }], isError: false, timestamp: 2 });
  await streamSimple(model, context, turn.options(options)).result();
  expect(bodies).toHaveLength(2);
  for (const body of bodies) {
    expect(body.reasoning).toEqual({ experimental: { persistent: { deadline: "24h" } } });
    expect(body.tools).toEqual([{ type: "clock" }]);
    expect(body.include).toContain("reasoning.encrypted_content");
    expect(body).not.toHaveProperty("service_tier");
  }
  expect(bodies[1].input).toEqual([expect.objectContaining({ role: "user" }), ...output,
    expect.objectContaining({ type: "function_call_output", call_id: "call_2" })]);
  await streamSimple(model, context, options).result();
  expect(bodies[2].reasoning).toMatchObject({ effort: "high" });
  expect(bodies[2].tools).toBeUndefined();
});

it("keeps the cutoff across compaction and rejects expired continuations", async () => {
  const turn = new PersistentTurn();
  const hooks = turn.options({});
  const payload = { model: model.id, input: [], tools: [{ type: "function" }, { type: "clock" }] };
  const deadline = { type: "reasoning_deadline", deadline: "2099-01-01T00:00:00Z" };
  await hooks.onProviderStreamEvent?.({ type: "response.completed", response: { output: [deadline] } }, model);
  expect(await hooks.onPayload?.(payload, model)).toMatchObject({ input: [deadline], tools: payload.tools });
  await hooks.onProviderStreamEvent?.({ type: "response.completed", response: {
    output: [{ ...deadline, deadline: "2000-01-01T00:00:00Z" }] } }, model);
  await expect(hooks.onPayload?.(payload, model)).rejects.toThrow("reasoning_deadline_exceeded");
});
