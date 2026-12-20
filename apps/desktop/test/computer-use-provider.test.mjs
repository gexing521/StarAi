import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { genericModelConfig } from "@pi-desktop/agent-runtime";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { createSessionCoordination } = await import("../electron/main/runtime/session-coordination.ts");
const { resolveComputerUseProvider } = await import("../electron/main/computer-use/provider.ts");

function fixture() {
  const activeTurns = new Map();
  const coordination = createSessionCoordination({
    activeTurns, getMainWindow: () => null, getViewingSessionId: () => null,
  });
  const start = (sessionId, turnId, providerId, modelId) => {
    activeTurns.set(sessionId, turnId);
    coordination.recordTurnStart(sessionId, turnId, { providerId, modelId });
  };
  const providers = [
    { id: "default", name: "Local", enabled: true, authKind: "none", models: [{ id: "text" }] },
    { id: "routed", name: "Routed", enabled: true, authKind: "api_key", models: [{ id: "image" }] },
  ];
  const reads = [];
  const input = {
    host: { async call(method, params) {
      assert.equal(method, "providers.getSecret", "never re-read mutable session preferences");
      reads.push(params.id);
      return { value: "fixture-key" };
    } },
    listProviders: async () => providers,
    catalog: { modelConfigFor: ({ modelId }) => ({
      ...genericModelConfig(modelId), input: modelId === "image" ? ["text", "image"] : ["text"],
    }) },
    vendorOAuth: {},
    activeTurnModel: coordination.activeTurnModel,
  };
  const resolve = (sessionId) => resolveComputerUseProvider({ ...input, sessionId });
  return { start, coordination, providers, reads, input, resolve };
}

test("Computer follows the exact launch result across default, routed and switched turns", async () => {
  const { start, coordination, reads, resolve } = fixture();
  start("s", "t1", "default", "text");
  start("other", "t2", "routed", "image");
  const first = await resolve("s");
  assert.equal(first.id, "default");
  assert.equal(first.modelId, "text");
  assert.equal(first.supportsVision, false);
  assert.deepEqual(reads, []);
  assert.equal((await resolve("other")).supportsVision, true);
  start("s", "t3", "routed", "image");
  coordination.releaseTurnClaims("s", "t1");
  const switched = await resolve("s");
  assert.equal(switched.id, "routed");
  assert.equal(switched.modelId, "image");
  assert.deepEqual(reads, ["routed", "routed"]);
  coordination.releaseTurnClaims("s", "t3");
  assert.equal(await resolve("s"), null);
  assert.equal((await resolve("other")).id, "routed");
});

test("Computer does not redirect a disabled, missing or superseded route to a different account", async () => {
  const { start, providers, input, reads, resolve } = fixture();
  start("s", "gone", "missing", "image");
  assert.equal(await resolve("s"), null);
  start("s", "disabled", "routed", "image");
  providers[1].enabled = false;
  assert.equal(await resolve("s"), null);
  providers[1].enabled = true;
  input.listProviders = async () => {
    start("s", "new", "default", "text");
    return providers;
  };
  assert.equal(await resolve("s"), null);
  assert.deepEqual(reads, []);
});

test("Computer uses the current OAuth model's endpoint, vision override and request auth", async () => {
  const { start, input, providers, reads, resolve } = fixture();
  start("s", "t1", "routed", "image");
  providers[1].authKind = "oauth";
  providers[1].models[0] = {
    id: "image", supportsImages: true, contextWindow: 64000, maxTokens: 4096, thinkingLevels: [],
  };
  input.vendorOAuth = {
    async bindingFor(id, modelId) {
      assert.deepEqual([id, modelId], ["routed", "image"]);
      return { baseUrl: "https://fixture.invalid/v1", apiStyle: "chat_completions", modelConfig: genericModelConfig(modelId) };
    },
    async resolveAuth(id) { return { account: id }; },
  };
  const provider = await resolve("s");
  assert.equal(provider.baseUrl, "https://fixture.invalid/v1");
  assert.equal(provider.supportsVision, true);
  assert.deepEqual(await provider.resolveAuth(), { account: "routed" });
  assert.deepEqual(reads, []);
});
