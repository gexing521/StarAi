import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { createSessionLaunchRuntime } = await import("../electron/main/runtime/session-launch.ts");

const model = "gpt-6.2-astra";
const top = "starai-managed-top";
const other = "starai-managed-other";
const provider = (id) => ({
  id, name: id, authKind: "none",
  models: [{ id: "gpt-6.2-sol", thinkingLevels: [] }, { id: model, thinkingLevels: [] }],
});

function launchFixture(getPendingStarAiSync) {
  const state = { providers: [], defaults: {} };
  const shell = { id: "cmd", label: "Command Prompt", dialect: "cmd", available: true, isDefault: true };
  const host = {
    isAvailable: () => true,
    async call(method) {
      switch (method) {
        case "commandShells.list": return { configuredId: "cmd", effective: shell, fallback: false, choices: [shell] };
        case "settings.get": return state.defaults;
        case "providers.list": return { providers: state.providers };
        case "providers.getSecret": return {};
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
    logger: { app() {} }, userMcp: { setRecords() {}, toolsForProject: async () => [] },
    plugins: { listLoaded: () => [], getSkills: () => [], getTools: () => [], getAgentExtensions: () => [] },
    sessionProjects: new Map(), dataDir: "", vendorOAuth: {},
    modelsDevCatalog: { configureAccount() {}, ensureLoaded: async () => {}, findModel: () => undefined },
    getWorkspacePath: () => null, pluginActiveInProject: () => true,
    bindingForModel: (row, id) => row.models.find((m) => m.id === id),
    effectiveSubagentModelConfig: () => ({}), normalizeThinkingLevel: () => "off",
  });
  return { state, launch: (session = {}, settings = {}) => runtime.resolveAgentRuntimeLaunch("first-chat", session, settings) };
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
});
