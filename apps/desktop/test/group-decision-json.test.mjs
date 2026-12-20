import assert from "node:assert/strict";
import test from "node:test";
import { requestGroupDecision } from "../electron/main/services/group-decision.ts";

const flash = { providerId: "starai-managed-flash", modelId: "deepseek-v4.1-flash" };
const leader = { providerId: "starai-managed-leader", modelId: "claude-opus-5-5" };

async function decide(mode, pins) {
  const calls = [];
  const request = requestGroupDecision({
    resolveDecisionCandidates: async () => pins,
    resolveEmployeeLaunch: async ({ overridePin: pin }) => ({
      ...pin, thinkingLevel: "off",
      provider: { id: pin.providerId, modelId: pin.modelId, name: "Fixture", apiStyle: "chat_completions",
        baseUrl: "https://example.invalid/v1", authKind: "none", apiKey: "", supportsReasoning: false, supportedThinkingLevels: ["off"] },
    }),
    completeTurn: async (provider, context, thinking, options) => {
      calls.push({ model: provider.modelId, tools: context.tools, jsonObject: options.jsonObject });
      if (calls.length < pins.length) throw new Error("unavailable");
      return { text: '{"action":"done"}' };
    },
  }, { id: "group", providerId: flash.providerId }, { mode, memberIds: ["a", "b"] }, new AbortController().signal, () => {});
  assert.equal(await request({ system: "Return JSON", transcript: "[]", query: "go", maxOutputTokens: 220 }), '{"action":"done"}');
  return calls;
}

test("handoff JSON follows the actual managed Flash candidate, not the session or candidate order", async () => {
  const alternate = { ...flash, providerId: "starai-managed-alternate" };
  assert.deepEqual(await decide("handoff", [flash, leader, alternate]), [
    { model: flash.modelId, tools: undefined, jsonObject: true },
    { model: leader.modelId, tools: undefined, jsonObject: undefined },
    { model: alternate.modelId, tools: undefined, jsonObject: true },
  ]);
});

test("smart discussion and non-managed Flash pins never opt into JSON", async () => {
  assert.equal((await decide("discuss", [flash]))[0].jsonObject, undefined);
  assert.equal((await decide("handoff", [{ ...flash, providerId: "custom" }]))[0].jsonObject, undefined);
});
