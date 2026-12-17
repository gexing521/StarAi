import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { createCatalogSlice } = await import("../src/stores/slices/catalog-slice.ts");
const { createCatalogRuntime } = await import("../src/stores/runtime/catalog-runtime.ts");
const { api } = await import("../src/lib/api.ts");

test("provider refresh retains the active remote identity when its host temporarily disappears", async t => {
  const remote = { id: "remote:fixture", source: "remote", projectPath: "/unsafe-remote-path", remoteProjectId: "project", capabilities: { canPrompt: true, canStop: true } };
  let state = { activeSessionId: remote.id, sessions: [remote], sessionMeta: {}, providerModels: {} };
  const slice = createCatalogSlice({ catalogRuntime: createCatalogRuntime(), get: () => state, set: patch => { state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) }; }, decorateSessions: sessions => sessions });
  t.mock.method(api, "listProviders", async () => ({ providers: [] }));
  t.mock.method(api, "listSessions", async () => ({ sessions: [] }));
  t.mock.method(api, "getSettings", async () => ({}));
  t.mock.method(api, "getOnboarding", async () => ({}));
  await slice.refreshProviders();
  assert.equal(state.sessions[0]?.id, remote.id);
  assert.equal(state.sessions[0]?.source, "remote");
  assert.equal(state.sessions[0]?.projectPath, undefined);
  assert.equal(state.sessions[0]?.remoteProjectId, "project");
});

test("an authoritative returned remote summary replaces the retained one", async t => {
  const before = { id: "remote:fixture", source: "remote", capabilities: { canStop: true } };
  const after = { ...before, title: "current", projectPath: "/remote", capabilities: { canStop: false } };
  let state = { activeSessionId: before.id, sessions: [before], sessionMeta: {} };
  const slice = createCatalogSlice({ catalogRuntime: createCatalogRuntime(), get: () => state, set: patch => { state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) }; }, decorateSessions: sessions => sessions });
  t.mock.method(api, "listProviders", async () => ({ providers: [] }));
  t.mock.method(api, "listSessions", async () => ({ sessions: [after] }));
  t.mock.method(api, "getSettings", async () => ({}));
  t.mock.method(api, "getOnboarding", async () => ({}));
  await slice.refreshProviders();
  assert.equal(state.sessions.length, 1);
  assert.equal(state.sessions[0].title, "current");
  assert.equal(state.sessions[0].capabilities.canStop, false);
  assert.equal(state.sessions[0].projectPath, undefined);
});

test("provider publication precedes history and rejects late grants after sign-out", async t => {
  const history = Promise.withResolvers(), late = Promise.withResolvers();
  const local = { id: "external" }, managed = { id: "starai-managed-first" };
  let state = { providers: [local], sessions: [], providerModels: {}, sessionMeta: {} };
  const { createAccountCatalogSlice } = await import("../src/stores/slices/account-catalog-slice.ts");
  const slice = createAccountCatalogSlice({ catalogRuntime: createCatalogRuntime(), get: () => state,
    set: patch => { state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) }; },
    decorateSessions: rows => rows });
  Object.assign(state, slice);
  t.mock.method(api, "listProviders", async () => ({ providers: [local, managed] }));
  t.mock.method(api, "listSessions", () => history.promise);
  t.mock.method(api, "getSettings", async () => ({}));
  t.mock.method(api, "getOnboarding", async () => ({}));
  slice.receiveStarAiDirectory({ phase: "syncing", preview: ["cached"] });
  assert.deepEqual(state.providers, [local]);
  slice.receiveStarAiDirectory({ phase: "ready" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(state.providers, [local, managed]);
  assert.equal(state.starAiDirectory.phase, "ready");
  api.listProviders.mock.mockImplementation(() => late.promise);
  const pending = slice.refreshProviders();
  slice.receiveStarAiDirectory({ phase: "signedOut" });
  late.resolve({ providers: [local, managed] });
  history.resolve({ sessions: [] });
  await pending;
  assert.deepEqual(state.providers, [local]);
  assert.equal(state.starAiDirectory.phase, "signedOut");
});
