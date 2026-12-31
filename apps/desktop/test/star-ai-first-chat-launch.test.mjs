import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildProviderModel, createProviderModels } from "../../../packages/agent-runtime/dist/provider-binding.js";
import { requestThinkingLevel } from "../../../packages/agent-runtime/dist/thinking-level.js";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { createSessionLaunchRuntime } = await import("../electron/main/runtime/session-launch.ts");

const model = "gpt-6.2-astra";
const top = "starai-managed-top";
const other = "starai-managed-other";
const provider = (id) => ({
  id, name: id, authKind: "none",
  models: [{ id: "gpt-6.2-sol", thinkingLevels: [] }, { id: model, thinkingLevels: [] }],
});

function launchFixture(getPendingStarAiSync, modelsDevCatalog = {
  configureAccount() {}, ensureLoaded: async () => {}, findModel: () => undefined,
}) {
  const state = { providers: [], defaults: {}, recoveries: 0 };
  const shell = { id: "cmd", label: "Command Prompt", dialect: "cmd", available: true, isDefault: true };
  const host = {
    isAvailable: () => true,
    async call(method) {
      switch (method) {
        case "commandShells.list": return { configuredId: "cmd", effective: shell, fallback: false, choices: [shell] };
        case "settings.get": return state.defaults;
        case "providers.list": return { providers: state.providers };
        case "providers.getSecret": return { value: "fixture" };
        case "skills.active": return { skills: [] };
        case "agents.active": return { subagents: [] };
        case "skills.disabledBuiltins":
        case "agents.disabledBuiltins": return { disabled: [] };
        case "mcp.active": return { servers: [] };
        default: throw new Error("Unexpected host call " + method);
      }
    },
  };
  const runtime = createSessionLaunchRuntime({
    runtimeState: { host }, getPendingStarAiSync,
    recoverStarAiDirectory: () => {
      state.recoveries++;
      return state.recover?.();
    },
    logger: { app() {} }, userMcp: { setRecords() {}, toolsForProject: async () => [] },
    plugins: { listLoaded: () => [], getSkills: () => [], getTools: () => [], getAgentExtensions: () => [] },
    sessionProjects: new Map(), dataDir: "", vendorOAuth: {},
    modelsDevCatalog,
    getWorkspacePath: () => null, pluginActiveInProject: () => true,
    bindingForModel: (row, id) => row.models.find((m) => m.id === id),
    effectiveSubagentModelConfig: () => ({}), normalizeThinkingLevel: (level) => level ?? "off",
  });
  return { state, launch: (session = {}, settings = {}, overrides) => runtime.resolveAgentRuntimeLaunch("first-chat", session, settings, overrides) };
}

test("a first chat started during account sync uses the newly published default group", async () => {
  const publishing = Promise.withResolvers();
  const admission = Promise.withResolvers();
  const { state, launch } = launchFixture(() => {
    admission.resolve();
    return publishing.promise;
  });
  const result = launch();
  await Promise.race([admission.promise, result.then(() => assert.fail("Turn started before publication"))]);
  state.providers = [provider(other), provider(top)];
  state.defaults = { defaultProviderId: top, defaultModelId: model };
  publishing.resolve();
  const { sidecarParams } = await result;
  assert.equal(sidecarParams.provider.id, top);
  assert.equal(sidecarParams.provider.modelId, model);
});

test("defaults are refreshed when publication finished after the caller read settings", async () => {
  const { state, launch } = launchFixture(() => undefined);
  state.providers = [provider(other), provider(top)];
  state.defaults = { defaultProviderId: top, defaultModelId: model };
  const result = await launch({}, { defaultProviderId: other, defaultModelId: "gpt-6.2-sol" });
  assert.equal(result.providerId, top);
  assert.equal(result.modelId, model);
});

test("explicit and default custom providers work during a managed sync failure", async () => {
  const failure = Object.assign(new Error("Catalog unavailable"), { errorCode: "STARAI_CATALOG_FAILED" });
  const { state, launch } = launchFixture(() => Promise.reject(failure));
  state.providers = [provider("custom"), provider(other)];
  assert.equal((await launch({ providerId: "custom", modelId: model })).providerId, "custom");
  assert.equal((await launch({}, { defaultProviderId: "custom", defaultModelId: model })).providerId, "custom");
  await assert.rejects(launch({ providerId: other, modelId: model }), (error) => error === failure);
});

test("a managed pin removed from the published groups requires a new selection", async () => {
  const { state, launch } = launchFixture(() => Promise.resolve());
  state.providers = [provider(other)];
  await assert.rejects(launch({ providerId: top, modelId: model }), { errorCode: "MODEL_NOT_CONFIGURED" });
  assert.equal(state.recoveries, 0);
});

test("a suspended first chat recovers its selected group before launch, not another group's copy", async () => {
  const { state, launch } = launchFixture();
  const choice = { providerId: top, modelId: "gpt-6.3-astra", thinkingLevel: "high" };
  const models = [{ id: choice.modelId, thinkingLevels: [] }];
  state.providers = [{ ...provider(other), models }];
  state.recover = async () => { state.providers.push({ ...provider(top), models }); };
  const { sidecarParams } = await launch(choice);
  assert.equal(sidecarParams.provider.id, top);
  assert.equal(sidecarParams.provider.modelId, choice.modelId);
  await launch(choice);
  assert.equal(state.recoveries, 1);
});

test("an empty provider list reloads the published default instead of the first row", async () => {
  const { state, launch } = launchFixture();
  state.recover = async () => {
    state.providers = [provider(other), provider(top)];
    state.defaults = { defaultProviderId: top, defaultModelId: model };
  };
  const result = await launch();
  assert.equal(result.providerId, top);
  assert.equal(result.modelId, model);
  assert.equal(state.recoveries, 1);
});

test("a withdrawn managed default must not route the prompt to a custom provider", async () => {
  const { state, launch } = launchFixture();
  state.providers = [provider("custom")];
  state.recover = async () => {};
  await assert.rejects(launch({}, { defaultProviderId: top, defaultModelId: model }), {
    errorCode: "MODEL_NOT_CONFIGURED",
  });
  assert.equal(state.recoveries, 1);
});

test("recovery fails closed for withdrawn groups and preserves catalog errors", async () => {
  const { state, launch } = launchFixture();
  const choice = { providerId: top, modelId: model };
  state.providers = [provider("custom"), provider(other)];
  await assert.rejects(launch({ providerId: "missing-custom", modelId: model }), { errorCode: "MODEL_NOT_CONFIGURED" });
  assert.equal(state.recoveries, 0);
  state.recover = async () => {};
  await assert.rejects(launch(choice), { errorCode: "MODEL_NOT_CONFIGURED" });
  assert.equal(state.recoveries, 1);
  const failure = Object.assign(new Error("Offline"), { errorCode: "STARAI_UNAVAILABLE" });
  state.recover = async () => { throw failure; };
  await assert.rejects(launch(choice), error => error === failure);
  assert.equal(state.recoveries, 2);
});

test("managed accounts inherit published effort levels in outgoing chat requests", async (t) => {
  const { ModelsDevCatalog } = await import("../electron/main/models-dev-catalog.ts");
  const catalogPath = fileURLToPath(new URL("../resources/models.dev/api.json", import.meta.url));
  const catalog = new ModelsDevCatalog({ catalogPath });
  assert.equal(await catalog.ensureLoaded(), true);

  for (const modelId of ["gpt-6.2-astra", "claude-haiku-5-5", "deepseek-v4.1-flash", "deepseek-v4-pro"]) {
    await t.test(modelId, async () => {
      const domestic = modelId.startsWith("deepseek-");
      const claude = modelId.startsWith("claude-");
      const contextWindow = domestic || claude ? 1_000_000 : 256_000;
      const binding = { id: modelId, thinkingLevels: [], contextWindow, contextWindowSource: "user" };
      const defaultEffort = domestic ? "max" : "high";
      const provider = {
        id: "starai-managed-test", name: "StarAI", starAiGroup: { id: domestic ? "国产模型" : claude ? "claude-official" : "other" }, vendorKey: "custom", apiStyle: "chat_completions",
        baseUrl: "http://127.0.0.1:1/v1", authKind: "api_key", modelId, models: [binding],
      };
      const target = { ...provider, providerId: provider.id };
      const { state, launch } = launchFixture(undefined, catalog);
      state.providers = [provider];
      for (const [stored, expected, offOnly] of [
        [undefined, defaultEffort], ["off", defaultEffort], ["omit", defaultEffort], ["high", "high"],
        ["low", "low"], ["max", "max"], ["off", "off", true],
      ]) {
        if (offOnly) {
          state.providers = [{ ...provider, models: [{ ...binding, thinkingLevels: ["off"] }] }];
        }
        const { sidecarParams } = await launch({ providerId: provider.id, modelId, thinkingLevel: stored });
        assert.equal(sidecarParams.thinkingLevel, expected);
        assert.equal(sidecarParams.provider.modelConfig.contextWindow, contextWindow);
        if (modelId.startsWith("deepseek-") && !offOnly) {
          assert.deepEqual(sidecarParams.provider.supportedThinkingLevels.filter(level => level !== "off"),
            ["low", "high", "max"]);
        }
        const model = buildProviderModel(sidecarParams.provider);
        let payload;
        await createProviderModels(sidecarParams.provider, model).streamSimple(model, {
          messages: [{ role: "user", content: "Test", timestamp: 1 }],
        }, {
          reasoning: requestThinkingLevel(model, sidecarParams.thinkingLevel), maxRetries: 0,
          fetch: async (_url, init) => {
            payload = JSON.parse(init.body);
            return new Response("data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
          },
        }).result();
        assert.ok(payload, "the request reached the transport");
        assert.equal(payload.reasoning_effort, offOnly ? undefined : expected);
        if (modelId.startsWith("deepseek-") && !offOnly) {
          assert.deepEqual(payload.thinking, { type: "enabled" });
        }
      }
      assert.deepEqual(binding.thinkingLevels, []);
      const custom = { ...provider, id: "custom-endpoint" };
      catalog.configureAccount(custom);
      const customModel = catalog.modelConfigFor({ ...target, providerId: custom.id });
      if (modelId.startsWith("deepseek-")) {
        state.providers = [custom];
        const { sidecarParams } = await launch({ providerId: custom.id, modelId, thinkingLevel: "high" });
        assert.equal(buildProviderModel(sidecarParams.provider).compat.supportsReasoningEffort, false);
      } else {
        assert.equal(customModel.reasoning, false);
      }
    });
  }
});

test("canvas uses an exact enabled chat route for one launch without repinning a session", async () => {
  const { state, launch } = launchFixture(() => undefined);
  const canvas = { providerId: other, modelId: "gpt-6.3-astra", studio: true };
  const session = { providerId: top, modelId: model };
  const route = { ...provider(other), starAiGroup: { id: "creative", chatModels: [canvas.modelId] } };
  route.models.push({ id: canvas.modelId, thinkingLevels: [] });
  state.providers = [provider(top), route];
  const { sidecarParams } = await launch(session, {}, canvas);
  assert.equal(sidecarParams.provider.id, canvas.providerId);
  assert.equal(sidecarParams.provider.modelId, canvas.modelId);
  assert.equal((await launch(session)).modelId, model);
  route.starAiGroup.chatModels = [];
  await assert.rejects(launch(session, {}, canvas), { errorCode: "MODEL_NOT_CONFIGURED" });
});
