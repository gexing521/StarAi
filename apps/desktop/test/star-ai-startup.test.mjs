import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import { setImmediate } from "node:timers/promises";
import test from "node:test";

const electron = "data:text/javascript," + encodeURIComponent(`
  import { EventEmitter } from "node:events";
  export const app = Object.assign(new EventEmitter(), {commandLine: {hasSwitch: () => false}});
`);
const relay = "data:text/javascript," + encodeURIComponent(`
  let partition;
  export function setPartition(value) { partition = value; }
  export function starAiPartition() { return partition; }
  export function closeStarAiTopUp() {}
  export function openStarAiTopUp() { throw new Error("Unexpected top-up window during sign-in."); }
  export function hasStarAiCookie(profile) { return profile.signedIn; }
  export async function openStarAiLogin(_parent, profile) {
    profile.prompts++;
    await profile.onOpen?.();
    profile.signedIn = true;
  }
`);
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === "electron") return { url: electron, shortCircuit: true };
  if (specifier === "./star-ai-login" || specifier === "./star-ai-topup") {
    return { url: relay, shortCircuit: true };
  }
  if (context.parentURL?.includes("/electron/main/") && /^\.\/star-ai-[\w-]+$/.test(specifier)) {
    return next(specifier + ".ts", context);
  }
  return next(specifier, context);
} });
const { createStarAiStartupCheck, watchStarAiStartup } = await import("../electron/main/star-ai-startup.ts");
const { createStarAiAccount } = await import("../electron/main/star-ai-account.ts");
const { app } = await import(electron);
const { setPartition } = await import(relay);
hooks.deregister();

test("managed Claude account wiring reuses the persisted installation identity after restart", async () => {
  const secrets = new Map();
  const sent = [];
  let snapshot = null;
  let bindings = [];
  setPartition({
    signedIn: true,
    async fetch(url, init) {
      const path = new URL(url).pathname;
      if (path === "/api/user/auth/refresh") return Response.json({ success: true, data: {
        access_token: "fixture", access_expires_at: Date.now() / 1000 + 900,
        user: { id: 1, username: "Example" }, session: { sid: "fixture" },
      } });
      if (path === "/api/user/desktop/bootstrap") return legacyRelay();
      if (path === "/api/user/self/groups") return Response.json({ success: true, data: { "claude企业组": { ratio: 1.68 } } });
      if (path === "/api/pricing") return Response.json({ success: true, vendors: [], data: [
        { model_name: "claude-haiku-5-5", enable_groups: ["claude企业组"] },
      ] });
      if (path === "/api/user/models") return Response.json({ success: true, data: ["claude-haiku-5-5"] });
      assert.equal(path, "/pg/chat/completions");
      const body = JSON.parse(init.body);
      const identity = JSON.parse(body.metadata.user_id);
      assert.equal(identity.session_id, init.headers.get("x-claude-code-session-id"));
      assert.match(identity.device_id, /^[0-9a-f]{64}$/);
      assert.equal(body.messages[1].content, "Calculate 19 + 24.");
      sent.push(identity);
      return Response.json({ choices: [{ message: { role: "assistant", content: "43" }, finish_reason: "stop" }] });
    },
  });
  const host = { async call(method, args) {
    if (method === "secrets.getForRuntime") return { value: secrets.get(args.secretRef) ?? null };
    if (method === "secrets.set") { secrets.set(args.secretRef, args.value); return; }
    if (method === "settings.get") return {};
    if (method === "providers.starAiSelection") return { selection: snapshot };
    assert.equal(method, "providers.starAiConfigure");
    bindings = args.groups;
    snapshot = { accountId: args.accountId, groups: bindings.map(({ baseUrl, secretValue, ...row }) => row), selection: args.selection };
  } };
  for (let restart = 0; restart < 2; restart++) {
    const account = createStarAiAccount(() => host, () => null);
    try {
      const catalog = await account.catalog();
      assert.equal(catalog.selection.group, "claude企业组");
      const binding = bindings[0];
      const response = await fetch(binding.baseUrl + "/chat/completions", {
        method: "POST", headers: { Authorization: "Bearer " + binding.secretValue, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "claude-haiku-5-5", messages: [{ role: "user", content: "Calculate 19 + 24." }] }),
      });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).choices[0].message.content, "43");
    } finally {
      account.close();
    }
  }
  assert.equal(secrets.size, 1);
  assert.equal(sent[0].device_id, sent[1].device_id);
  assert.notEqual(sent[0].session_id, sent[1].session_id);
});

test("only a visible, ready main window prompts, once per visit or explicit relaunch", async () => {
  let ready = false;
  let visible = false;
  let attempts = 0;
  let finish;
  const window = Object.assign(new EventEmitter(), {
    isVisible: () => visible, isMinimized: () => false, isDestroyed: () => false, isFocused: () => visible,
  });
  const catalog = { account: { id: 1, name: "Example" }, groups: [], selection: null };
  const setups = [];
  const checkStartup = createStarAiStartupCheck({ setupOnOpen: () => {
    attempts++;
    return new Promise((resolve, reject) => { finish = { resolve, reject }; });
  } }, () => ready, (value) => setups.push(value), assert.fail);
  const check = () => checkStartup(window);
  try {
    check();
    ready = true;
    check();
    assert.equal(window.listenerCount("show"), 1);
    assert.equal(attempts, 0);
    visible = true;
    window.emit("show");
    check();
    app.emit("activate");
    assert.equal(attempts, 1);
    finish.reject(Object.assign(new Error("closed"), { errorCode: "STARAI_LOGIN_CANCELLED" }));
    await setImmediate();
    window.emit("focus");
    check();
    assert.equal(attempts, 1);
    assert.deepEqual(setups, []);
    app.emit("second-instance");
    assert.equal(attempts, 2);
    finish.resolve(catalog);
    await setImmediate();
    assert.deepEqual(setups, [catalog]);
    visible = false;
    window.emit("hide");
    app.emit("activate");
    assert.equal(attempts, 2);
    visible = true;
    window.emit("show");
    assert.equal(attempts, 3);
    finish.resolve(null);
    await setImmediate();
  } finally {
    window.emit("closed");
  }
  app.emit("activate");
  assert.equal(attempts, 3);
});

test("returning to the app resumes a sign-in deferred before its window opened", async () => {
  let focused = true;
  let attempts = 0;
  const ready = Promise.withResolvers();
  const window = Object.assign(new EventEmitter(), {
    isVisible: () => true, isMinimized: () => false, isDestroyed: () => false, isFocused: () => focused,
  });
  const check = watchStarAiStartup(window, { async setupOnOpen() {
    if (++attempts === 1) await ready.promise;
    return null;
  } }, () => true, assert.fail, assert.fail);
  try {
    check();
    focused = false;
    ready.reject(Object.assign(new Error(), { errorCode: "STARAI_LOGIN_DEFERRED" }));
    await setImmediate();
    assert.equal(attempts, 1);
    focused = true;
    window.emit("focus");
    await setImmediate();
    assert.equal(attempts, 2);
  } finally {
    window.emit("closed");
  }
});

test("first sign-in selects Astra in the exact top GPT group and respects subsequent choices and entitlements", async () => {
  const topGroup = "gpt顶级渠道";
  const astra = "gpt-6.2-astra";
  const groups = ["default", topGroup];
  let modelsInTopGroup = [astra, "other"];
  let saved = null;
  const chatRequests = [];
  const loginOpened = Promise.withResolvers();
  const finishLogin = Promise.withResolvers();
  const flushing = Promise.withResolvers();
  const finishFlush = Promise.withResolvers();
  const publishing = Promise.withResolvers();
  const finishPublish = Promise.withResolvers();
  const profile = {
    signedIn: false, prompts: 0,
    onOpen() { loginOpened.resolve(); return finishLogin.promise; },
    cookies: { flushStore() { flushing.resolve(); return finishFlush.promise; } },
    async fetch(url, init) {
      const { pathname, searchParams } = new URL(url);
      if (pathname === "/pg/chat/completions") {
        const { group, model } = JSON.parse(init.body);
        chatRequests.push({ group, model });
        return Response.json({ ok: true });
      }
      if (pathname === "/api/user/auth/refresh") return Response.json({ success: true, data: {
        access_token: "fixture", access_expires_at: Date.now() / 1000 + 900,
        user: { id: 1, username: "Example" }, session: { sid: "fixture" },
      } });
      if (pathname === "/api/user/desktop/bootstrap") return legacyRelay();
      if (pathname === "/api/user/self/groups") return Response.json({ success: true, data: { default: {}, [topGroup]: {} } });
      if (pathname === "/api/pricing") return Response.json({ success: true, vendors: [],
        data: [astra, "other"].map(model_name => ({ model_name, enable_groups: groups })),
      });
      assert.equal(pathname, "/api/user/models");
      return Response.json({ success: true, data: searchParams.get("group") === topGroup ? modelsInTopGroup : [astra, "other"] });
    },
  };
  setPartition(profile);
  const host = { async call(method, args) {
    if (method === "settings.get") return {};
    if (method === "providers.starAiSelection") return { selection: saved };
    assert.equal(method, "providers.starAiConfigure");
    publishing.resolve();
    await finishPublish.promise;
    saved = { accountId: args.accountId, groups: args.groups, selection: args.selection };
  } };
  const account = createStarAiAccount(() => host, () => null, {
    resolveModelReleaseDate: (id) => id === "other" ? "2099-01-01" : undefined,
  });
  try {
    const startup = account.setupOnOpen(() => true);
    await loginOpened.promise;
    assert.equal(account.pendingDirectorySync(), undefined);
    assert.equal(account.recoverDirectory(), undefined, "never wait for an interactive login");
    finishLogin.resolve();
    await flushing.promise;
    const pendingDirectory = account.pendingDirectorySync();
    assert.ok(pendingDirectory);
    finishFlush.resolve();
    await publishing.promise;
    assert.equal(account.pendingDirectorySync(), pendingDirectory);
    assert.equal(account.recoverDirectory(), pendingDirectory);
    assert.equal(saved, null);
    finishPublish.resolve();
    const first = await startup;
    assert.deepEqual(await pendingDirectory, first);
    assert.equal(account.pendingDirectorySync(), undefined);
    const top = saved.groups.find(group => group.id === topGroup);
    assert.deepEqual(top.chatModels, ["other", astra]);
    assert.deepEqual(first.selection, { group: topGroup, model: astra, providerId: top.providerId });
    assert.deepEqual(first.selection, saved.selection);
    const response = await fetch(top.baseUrl + "/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + top.secretValue, "Content-Type": "application/json" },
      body: JSON.stringify({ model: first.selection.model, messages: [{ role: "user", content: "Hello" }] }),
    });
    assert.equal(response.status, 200);
    await response.json();
    assert.deepEqual(chatRequests, [{ group: topGroup, model: astra }]);

    const choice = await account.activate({ group: "default", model: astra });
    assert.deepEqual((await account.catalog()).selection, choice.catalog.selection);
    assert.equal(choice.catalog.selection.group, "default");

    saved = null;
    modelsInTopGroup = ["other"];
    const restricted = await account.login();
    assert.deepEqual([restricted.selection.group, restricted.selection.model], [topGroup, "other"]);
  } finally { account.close(); }
});

test("default GPT group matches gpt顶级渠道 even when its suffix changes on first sign-in or after rename", async () => {
  const astra = "gpt-6.2-astra";
  let currentTopGroup = "gpt顶级渠道[推荐]";
  let saved = null;
  const profile = {
    signedIn: true,
    prompts: 0,
    cookies: { flushStore: async () => {} },
    async fetch(url) {
      const { pathname } = new URL(url);
      if (pathname === "/api/user/auth/refresh") {
        return Response.json({
          success: true,
          data: {
            access_token: "fixture",
            access_expires_at: Date.now() / 1000 + 900,
            user: { id: 2, username: "SuffixTester" },
            session: { sid: "fixture-suffix" },
          },
        });
      }
      if (pathname === "/api/user/desktop/bootstrap") return legacyRelay();
      if (pathname === "/api/user/self/groups") {
        return Response.json({
          success: true,
          data: { default: {}, "gpt满血渠道": {}, [currentTopGroup]: {} },
        });
      }
      if (pathname === "/api/pricing") {
        return Response.json({
          success: true,
          vendors: [],
          data: [astra, "gpt-5.4"].map((model_name) => ({
            model_name,
            enable_groups: ["default", "gpt满血渠道", currentTopGroup],
          })),
        });
      }
      assert.equal(pathname, "/api/user/models");
      return Response.json({ success: true, data: [astra, "gpt-5.4"] });
    },
  };
  setPartition(profile);
  const host = {
    async call(method, args) {
      if (method === "settings.get") return {};
      if (method === "providers.starAiSelection") return { selection: saved };
      assert.equal(method, "providers.starAiConfigure");
      saved = { accountId: args.accountId, groups: args.groups, selection: args.selection };
    },
  };
  const account = createStarAiAccount(() => host, () => null);
  try {
    // First sign-in matches "gpt顶级渠道[推荐]" despite the suffix.
    const first = await account.catalog();
    assert.deepEqual([first.selection.group, first.selection.model], ["gpt顶级渠道[推荐]", astra]);

    // User switches model inside the same top GPT group, then operator renames suffix.
    const picked = await account.activate({ group: "gpt顶级渠道[推荐]", model: "gpt-5.4" });
    assert.deepEqual([picked.catalog.selection.group, picked.catalog.selection.model], ["gpt顶级渠道[推荐]", "gpt-5.4"]);

    currentTopGroup = "gpt顶级渠道-高速Pro";
    const migrated = await account.catalog();
    assert.deepEqual([migrated.selection.group, migrated.selection.model], ["gpt顶级渠道-高速Pro", "gpt-5.4"]);
  } finally {
    account.close();
  }
});

test("a single login configures every group, routes repeated models and preserves defaults", async () => {
  let snapshot = null;
  let settings = { defaultProviderId: "custom", defaultModelId: "my-chat" };
  let bindings = [];
  let groups = ["default", "premium"];
  const chats = [];
  const recovered = [];
  let published = ["shared", "gpt-image-2.6"];
  let outage = false;
  let videoModels = [{ model: "future", min_seconds: 2, max_seconds: 45, default_seconds: 5,
    min_images: 0, max_images: 50, max_videos: 10, max_audio: 10, resolutions: ["720p"],
    ratios: ["16:9"], billing_mode: "per-second", prices: { "720p": 0.3 } }];
  const profile = {
    signedIn: false, prompts: 0, cookies: { flushStore: async () => {} },
    async fetch(url, init) {
      const path = new URL(url).pathname;
      if (path === "/api/user/auth/refresh") return Response.json({ success: true, data: {
        access_token: "fixture", access_expires_at: Date.now() / 1000 + 900,
        user: { id: 1, username: "Example" }, session: { sid: "fixture" },
      } });
      if (path === "/api/user/desktop/bootstrap") return legacyRelay();
      if (path === "/api/user/self/groups") return Response.json({ success: true, studio_video_models: videoModels,
        data: Object.fromEntries(groups.map(g => [g, {desc:"Chat"}])) });
      if (path === "/api/pricing") return outage ? new Response(null, { status: 503 }) : Response.json({
        success: true, vendors: [], data: published.map(model_name => ({ model_name, enable_groups: groups })),
      });
      if (path === "/api/user/models") return Response.json({ success: true, data: [
        "shared", "gpt-image-2.6", "gk-video-3.5-lk", "minimax_h3_768p", "grok-imagine-video-1.5（按次）",
        "gpt-4o-mini-transcribe", "embedding-small", "gemini-3-pro-image-preview",
      ] });
      assert.equal(path, "/pg/chat/completions");
      chats.push(JSON.parse(init.body));
      return Response.json({ ok: true });
    },
  };
  setPartition(profile);
  const account = createStarAiAccount(() => ({ async call(method, args) {
    if (method === "settings.get") return settings;
    if (method === "providers.starAiSelection") return { selection: snapshot };
    if (method === "providers.starAiSuspend") {
      bindings = [];
      return {ok:true};
    }
    assert.equal(method, "providers.starAiConfigure");
    bindings = args.groups;
    snapshot = { accountId: args.accountId, videoPreference: args.videoPreference,
      groups: bindings.map(({baseUrl,secretValue,...row}) => row), selection: args.selection };
  } }), () => null, { onDirectoryRecovered: catalog => recovered.push(catalog) });
  try {
    const opened = Promise.withResolvers();
    const release = Promise.withResolvers();
    profile.onOpen = () => { opened.resolve(); return release.promise; };
    const startup = account.setupOnOpen(() => true);
    await opened.promise;
    const manual = account.login();
    release.resolve();
    assert.equal(await startup, null);
    const { selection } = await manual;
    assert.deepEqual([selection.group, selection.model], ["default", "shared"]);
    await assert.rejects(account.setVideoModel({ accountId: 2, model: "future" }), { errorCode: "STARAI_MODEL_UNAVAILABLE" });
    assert.deepEqual((await account.setVideoModel({ accountId: 1, model: "future" })).selection, selection);
    assert.equal((await account.catalog()).videoPreference, "future");
    assert.equal(account.studioDefaults().videoModel, "future");
    videoModels = [];
    assert.equal((await account.catalog()).videoPreference, undefined);
    assert.deepEqual(account.videoModels(), []);
    assert.equal(snapshot.videoPreference, undefined);
    await assert.rejects(account.setVideoModel({ accountId: 1, model: "future" }), { errorCode: "STARAI_MODEL_UNAVAILABLE" });
    const initial = [...bindings];
    assert.equal(initial.length, 2);
    assert.deepEqual(initial[0].models, ["gpt-image-2.6", "shared"]);
    assert.deepEqual(initial[0].chatModels, ["shared"]);
    assert.notEqual(initial[0].providerId, initial[1].providerId);
    for (const b of initial) {
      const response = await fetch(b.baseUrl + "/chat/completions", { method: "POST",
        headers: { Authorization: "Bearer " + b.secretValue, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "shared", group: "forged" }),
      });
      assert.equal(response.status, 200);
      await response.json();
    }
    assert.deepEqual(chats.map(c => [c.group,c.model]), [["default","shared"],["premium","shared"]]);
    settings = { defaultProviderId: initial[1].providerId, defaultModelId: "shared" };
    assert.equal((await account.setupOnOpen(() => true)).selection.group, "premium");
    assert.equal(bindings[1].secretValue, initial[1].secretValue);
    groups = ["default"];
    assert.equal((await account.catalog()).selection.group, "default");
    assert.deepEqual(bindings.map(b => b.id), ["default"]);
    published = ["gpt-image-2.6"];
    await assert.rejects(account.activate({ group: "default", model: "shared" }), {errorCode:"STARAI_MODEL_UNAVAILABLE"});
    assert.deepEqual(bindings.map(b => b.chatModels), [[]]);
    assert.equal(snapshot.selection, null);
    const media = bindings[0];
    const rejected = await fetch(media.baseUrl + "/chat/completions", { method:"POST",
      headers: { Authorization: "Bearer " + media.secretValue, "Content-Type": "application/json" },
      body: JSON.stringify({ model:"gpt-image-2.6" }),
    });
    assert.equal(rejected.status, 403);
    await rejected.text();
    outage = true;
    await assert.rejects(account.catalog(), {errorCode:"STARAI_UNAVAILABLE"});
    assert.deepEqual(bindings, []);
    await assert.rejects(account.recoverDirectory(), { errorCode: "STARAI_UNAVAILABLE" });
    outage = false;
    published = ["shared"];
    const recovery = account.recoverDirectory();
    assert.equal(account.recoverDirectory(), recovery, "concurrent launches share one catalog publication");
    assert.equal((await recovery).selection.model, "shared");
    assert.deepEqual(recovered, [await recovery], "notify the picker once after successful publication");
    assert.equal(bindings[0].providerId, initial[0].providerId);
    assert.equal(chats.length, 2, "republishing must not send any chat requests");
    assert.equal((await account.activate({ group: "default", model: "shared" })).catalog.selection.model, "shared");
    await account.restore();
    assert.deepEqual(bindings, []);
    assert.equal((await account.catalog()).selection.model, "shared");
    groups = [];
    assert.equal((await account.catalog()).selection, null);
    assert.equal(bindings.length, 0);
    assert.equal(profile.prompts, 1);
  } finally { account.close(); }
});

function legacyRelay() {
  return Response.json({ error: { type: "invalid_request_error", message: "Invalid URL (GET /api/user/desktop/bootstrap)" } }, { status: 404 });
}

test("suspended directory previews only display names after identity confirmation; retry publishes live grants only", async () => {
  for (const accountId of [42, 43]) {
    const events = [], phases = [], writes = [];
    const auth = Promise.withResolvers(), directory = Promise.withResolvers();
    const started = Promise.withResolvers();
    let response = directory.promise;
    let saved = { accountId: "42", groups: [{ id: "old", providerId: "private", models: ["old-model"], chatModels: ["old-model"] }] };
    const host = { async call(method, params) {
      if (method === "providers.starAiSelection") return { selection: saved };
      if (method === "providers.starAiSuspend") { if (saved) saved = { accountId: "42", groups: [] }; return; }
      if (method === "providers.starAiDisconnect") { saved = null; return; }
      if (method === "settings.get") return {};
      assert.equal(method, "providers.starAiConfigure"); writes.push(params.groups);
    } };
    setPartition({ signedIn: true, async fetch(url) {
      if (url.endsWith("/auth/refresh")) return auth.promise;
      assert.ok(url.endsWith("/desktop/bootstrap")); started.resolve(); return response;
    } });
    const account = createStarAiAccount(() => host, () => null, {
      onDirectoryStatus: event => events.push(event), timing: (key, ms) => { assert.ok(ms >= 0); phases.push(key); },
    });
    try {
      await account.restore();
      const pending = account.catalog();
      await setImmediate();
      assert.deepEqual(events, [{ phase: "connecting" }]);
      auth.resolve(Response.json({ success: true, data: { access_token: "private", access_expires_at: Date.now()/1000+500,
        user: { id: accountId, username: "private" }, session: { sid: "private" } } }));
      await started.promise;
      assert.deepEqual(events.at(-1), { phase: "syncing", preview: accountId === 42 ? ["old-model"] : [] });
      assert.deepEqual(writes, []);
      directory.resolve(new Response(null, { status: 503 }));
      await assert.rejects(pending);
      assert.equal(events.at(-1).phase, "failed");
      response = Response.json({ success: true, version: 1, account_id: accountId, data: {}, pricing: [], vendors: [], studio_video_models: [] },
        { headers: { "server-timing": "bootstrap;dur=2.3" } });
      assert.deepEqual((await account.catalog()).groups, []);
      assert.deepEqual(writes, [[]]);
      assert.equal(events.at(-1).phase, "ready");
      assert.equal(JSON.stringify(events).includes("private"), false);
      for (const key of ["auth", "preview", "bootstrap", "server", "bind", "host", "total"]) assert.ok(phases.includes(key));
    } finally { account.close(); }
  }
});
