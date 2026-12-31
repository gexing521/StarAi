import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HostProcess } from "@pi-desktop/host-runtime";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import { applyNodeNetworkProxy } from "../../../packages/agent-runtime/dist/node-proxy.js";
import { startSystemProxyRelay } from "../../../packages/agent-runtime/dist/system-proxy-relay.js";

// Only Electron's partition and the Host RPC boundary are fixtures. Use the
// production account, bootstrap parser, chat session and HTTP listener.
const login = "data:text/javascript," + encodeURIComponent(`
  let profile;
  export function setPartition(value) { profile = value; }
  export function starAiPartition() { return profile; }
  export function hasStarAiCookie() { return true; }
  export function closeStarAiTopUp() {}
  export function openStarAiTopUp() { throw new Error('Unexpected window'); }
  export function openStarAiLogin() { throw new Error('Unexpected login'); }
`);
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === "./star-ai-login" || specifier === "./star-ai-topup") return { url: login, shortCircuit: true };
  if (context.parentURL?.includes("/electron/main/") && /^\.\/star-ai-[\w-]+$/.test(specifier)) {
    return next(specifier + ".ts", context);
  }
  return next(specifier, context);
} });
const { createStarAiAccount } = await import("../electron/main/star-ai-account.ts");
const { setPartition } = await import(login);
hooks.deregister();

const group = "fixture-private-group";
const model = "claude-opus-5-6";
const other = "other-chat";
const added = "added-chat";

async function fixture(t, { shortAccess = false, realHost } = {}) {
  const f = {
    id: 42, sid: "fixture-private-login", grants: { [group]: [model, other] }, recommended: model,
    bindings: [], calls: [], events: [], errors: [],
    chat: () => Response.json({ ok: true }),
  };
  setPartition({
    cookies: { async flushStore() {} }, async clearStorageData() {},
    async fetch(url, init) {
      const path = new URL(url).pathname;
      if (path === "/api/user/auth/logout") return Response.json({ success: true });
      if (path === "/api/user/auth/refresh") {
        await f.renew?.();
        return Response.json({ success: true, data: {
          access_token: "fixture-private-token", access_expires_at: Date.now() / 1000 + (shortAccess ? 20 : 900),
          user: { id: f.id, username: "Example" }, session: { sid: f.sid },
        } });
      }
      if (path === "/api/user/desktop/bootstrap") {
        if (f.outage) return new Response(null, { status: 503 });
        return Response.json({ success: true, version: 1, account_id: f.id, vendors: [], studio_video_models: [],
          data: Object.fromEntries(Object.keys(f.grants).map(key => [key, {}])),
          pricing: Object.entries(f.grants).flatMap(([key, models]) => models.map(model_name => ({ model_name, enable_groups: [key] }))),
          starai_config: { recommended_models: [{ model: f.recommended }] },
        });
      }
      assert.equal(path, "/pg/chat/completions");
      const encoding = init.headers.get("Content-Encoding");
      const body = JSON.parse(encoding === "gzip" ? gunzipSync(init.body).toString() : init.body);
      f.calls.push({ body, signal: init.signal, encoding, bytes: Buffer.byteLength(init.body) });
      return f.chat(body, init.signal);
    },
  });
  let saved = null;
  const host = { async call(method, args) {
    if (method === "settings.get") return {};
    if (method === "providers.starAiSelection") return { selection: saved };
    if (method === "providers.starAiDisconnect" || method === "providers.starAiSuspend") {
      f.bindings = [];
      if (method === "providers.starAiDisconnect") saved = null;
      return;
    }
    assert.equal(method, "providers.starAiConfigure");
    await f.publish?.(args.groups);
    f.bindings = args.groups;
    saved = { accountId: args.accountId, selection: args.selection,
      groups: args.groups.map(({ baseUrl, secretValue, ...route }) => route) };
  } };
  f.account = createStarAiAccount(() => realHost ?? host, () => null, {
    onTransportEvent: event => f.events.push(event), onTransportError: error => f.errors.push(error),
  });
  t.after(() => f.account.close());
  f.initial = await f.account.catalog();
  f.original = f.bindings[0];
  return f;
}

test("workbench uses a live desktop grant and stops using it after withdrawal", async t => {
  const f = await fixture(t);
  const signal = new AbortController().signal;
  const body = { messages: [{ role: "user", content: "Hello" }], group: "untrusted", model: "other" };
  const result = await f.account.workbenchChat(model, body, signal);
  assert.deepEqual(await result.json(), { ok: true });
  assert.equal(f.calls[0].body.group, group);
  assert.equal(f.calls[0].body.model, model);
  f.grants = { [group]: [other] };
  await f.account.catalog();
  await assert.rejects(f.account.workbenchChat(model, body, signal), /unavailable/);
  assert.equal(f.calls.length, 1);
});

function send(binding, name = model, messages = [], signal) {
  return fetch(`${binding.baseUrl}/chat/completions`, {
    method: "POST", headers: { Authorization: `Bearer ${binding.secretValue}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: name, stream: true, messages }), signal,
  });
}

async function status(binding, name) {
  const response = await send(binding, name);
  await response.text();
  return response.status;
}

async function inactive(binding) {
  const result = await status(binding).catch(error => {
    assert.equal(error.name, "TypeError"); // A closed listener, rather than a draining one.
    return "closed";
  });
  assert.ok(result === "closed" || result === 401, `Expected an inactive binding, got ${result}`);
}

function stream(first = "partial") {
  let controller;
  const response = new Response(new ReadableStream({ start(c) {
    controller = c;
    c.enqueue(new TextEncoder().encode(`data: ${first}\n\n`));
  } }), { headers: { "Content-Type": "text/event-stream" } });
  return { response, finish() {
    controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
    controller.close();
  }, fail: error => controller.error(error) };
}

function blockPublication(f) {
  const started = Promise.withResolvers();
  const done = Promise.withResolvers();
  f.publish = groups => {
    f.publish = undefined;
    started.resolve(groups);
    return done.promise;
  };
  return { started: started.promise, ...done };
}

test("managed chat compresses large UTF-8 requests and records only bounded timing metadata", async t => {
  const f = await fixture(t);
  const id = "20261219084500123456789AbCdEfGhIjKlMnOp";
  f.chat = () => new Response("data: [DONE]\n\n", { headers: {
    "Content-Type": "text/event-stream", "X-Oneapi-Request-Id": id,
  } });
  const messages = [{ role: "user", content: "代码".repeat(12000) }];
  const large = await send(f.original, model, messages);
  assert.equal(await large.text(), "data: [DONE]\n\n");
  assert.equal(f.calls[0].encoding, "gzip");
  assert.deepEqual(f.calls[0].body, { group, model, messages, stream: true });
  const rawBytes = Buffer.byteLength(JSON.stringify(f.calls[0].body));
  assert.ok(f.calls[0].bytes < rawBytes);
  f.chat = () => Response.json({ ok: true }, { headers: { "X-Oneapi-Request-Id": "fixture-private-trace" } });
  assert.equal(await status(f.original), 200);
  assert.equal(f.calls[1].encoding, null);
  const events = f.events.filter(e => e.action === "chat");
  assert.equal(events.length, 2);
  assert.equal(events[0].requestId, id);
  assert.equal(events[0].requestBytes, rawBytes);
  assert.equal(events[0].wireBytes, f.calls[0].bytes);
  assert.equal(events[0].encoding, "gzip");
  assert.equal(events[1].encoding, "identity");
  assert.equal(events[1].wireBytes, events[1].requestBytes);
  assert.equal(events[1].requestId, undefined);
  for (const key of ["authMs", "serializeMs", "compressMs", "headersMs", "dispatchedAt"]) {
    assert.ok(Number.isFinite(events[0][key]) && events[0][key] >= 0, key);
  }
  assert.doesNotMatch(JSON.stringify(events), /fixture-private|代码|Bearer|127\.0\.0\.1/);
});

test("system proxy: a running tool turn keeps its original route across live and idle catalog changes", async t => {
  const destinations = [];
  const relay = await startSystemProxyRelay(async url => {
    const target = new URL(url);
    assert.equal(target.hostname, "127.0.0.1");
    destinations.push(target.port);
    return "DIRECT";
  });
  t.after(async () => { applyNodeNetworkProxy({ mode: "direct" }, {}); await relay.close(); });
  applyNodeNetworkProxy({ mode: "system" }, {}, relay.url);
  const f = await fixture(t);
  const tool = { id: "call_1", type: "function", function: { name: "inspect", arguments: "{}" } };
  const live = stream(JSON.stringify({ choices: [{ delta: { tool_calls: [tool] } }] }));
  f.chat = () => f.calls.length === 1 ? live.response : Response.json({ answer: "done" });
  const first = await send(f.original);
  assert.equal(first.status, 200);
  f.grants[group].push(added);
  await f.account.catalog();
  live.finish();
  const frames = (await first.text()).trim().split("\n\n");
  assert.equal(frames[1], "data: [DONE]");
  const calls = JSON.parse(frames[0].slice(6)).choices[0].delta.tool_calls;
  const executed = [];
  const messages = [{ role: "assistant", tool_calls: calls }];
  for (const call of calls) {
    executed.push(call.id);
    f.grants[group] = [model, added];
    await f.account.catalog();
    messages.push({ role: "tool", tool_call_id: call.id, content: "fixture-private-result" });
  }
  const next = await send(f.original, model, messages);
  assert.deepEqual(await next.json(), { answer: "done" });
  assert.deepEqual(executed, ["call_1"]);
  assert.deepEqual(f.calls.map(c => c.body.messages), [[], messages]);
  assert.deepEqual([...new Set(destinations)], [new URL(f.original.baseUrl).port]);
  assert.equal(f.bindings[0].baseUrl, f.original.baseUrl);
  assert.ok(f.bindings[0].secretValue === f.original.secretValue);
  assert.deepEqual(f.errors, []);
});

const binaryPath = fileURLToPath(new URL("../../../target/debug/pi-desktop-host-core" +
  (process.platform === "win32" ? ".exe" : ""), import.meta.url));
test("real Host: a previously launched client survives a directory transaction and loses withdrawn grants", {
  timeout: 60_000,
  skip: existsSync(binaryPath) ? false : "Requires a debug build of host-core",
}, async t => {
  const dataDir = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "transport-host-"));
  const realHost = new HostProcess({ binaryPath, dataDir, onStderr() {},
    env: { HOME: dataDir, USERPROFILE: dataDir, PI_DESKTOP_AGENTS_DIR: join(dataDir, ".agents") } });
  t.after(async () => { await realHost.dispose(); await rm(dataDir, { recursive: true, force: true }); });
  await realHost.handshake();
  const f = await fixture(t, { realHost });
  const id = f.initial.selection.providerId;
  const read = async () => {
    const { provider } = await realHost.call("providers.get", { id });
    const { value } = await realHost.call("providers.getSecret", { id });
    return { baseUrl: provider.baseUrl, secretValue: value, models: provider.starAiGroup.chatModels };
  };
  const original = await read();
  assert.equal(await status(original), 200);
  f.grants[group] = [model, added];
  await f.account.catalog();
  const current = await read();
  assert.deepEqual(current.models, [model, added]);
  assert.equal(current.baseUrl, original.baseUrl);
  assert.ok(current.secretValue === original.secretValue);
  assert.equal(await status(original, other), 403);
  assert.equal(await status(original), 200);
  assert.equal(await status(current, added), 200);
  await f.account.logout();
  assert.equal((await realHost.call("providers.get", { id })).provider, null);
  await inactive(original);
  assert.deepEqual(f.calls.map(c => c.body.model), [model, model, added]);
});

test("a recommendation reorder changes display order without replacing the binding or selection", async t => {
  const f = await fixture(t);
  f.recommended = other;
  const catalog = await f.account.catalog();
  assert.deepEqual(f.original.chatModels, [model, other]);
  assert.deepEqual(catalog.groups[0].chatModels, [other, model]);
  assert.equal(catalog.selection.model, model);
  assert.equal(f.bindings[0].baseUrl, f.original.baseUrl);
  assert.ok(f.bindings[0].secretValue === f.original.secretValue);
  assert.equal(await status(f.original), 200);
});

test("only the withdrawn model is cancelled; a failed Host publish cannot grant additions or resurrect removals", async t => {
  const f = await fixture(t);
  const kept = stream(), withdrawn = stream();
  f.chat = body => body.model === model ? kept.response : withdrawn.response;
  const live = await send(f.original);
  const revoked = await send(f.original, other);
  const gate = blockPublication(f);
  f.grants = { [group]: [model, added], extra: [model] };
  const refresh = f.account.catalog();
  const staged = await gate.started;
  const extra = staged.find(route => route.id === "extra");
  const during = [f.calls[0].signal.aborted, f.calls[1].signal.aborted];
  const before = [await status(f.original, added), await status(extra)];
  gate.reject(new Error("Host write failed"));
  await assert.rejects(refresh, /Host write failed/);
  assert.deepEqual(during, [false, true]);
  assert.deepEqual(before, [403, 401]);
  await assert.rejects(revoked.text());
  kept.finish();
  assert.match(await live.text(), /\[DONE\]/);
  f.chat = () => Response.json({ ok: true });
  await inactive(extra);
  assert.equal(await status(f.original, other), 403);
  assert.equal(await status(f.original, added), 403);
  assert.equal(await status(f.original), 200);
  await f.account.catalog();
  assert.equal(await status(f.original, added), 200);
  assert.deepEqual(f.calls.map(c => c.body.model), [model, other, model, added]);
  assert.deepEqual(f.errors, []);
});

test("queued refreshes publish in order and cannot re-enable an earlier grant", async t => {
  const f = await fixture(t);
  const gate = blockPublication(f);
  f.grants[group] = [model, added];
  const first = f.account.catalog();
  await gate.started;
  f.grants[group] = [model];
  const next = f.account.catalog();
  gate.resolve();
  await Promise.all([first, next]);
  assert.deepEqual(f.bindings[0].chatModels, [model]);
  assert.equal(await status(f.original, added), 403);
  assert.equal(await status(f.original, other), 403);
  assert.equal(await status(f.original), 200);
  assert.equal(f.calls.length, 1);
});

for (const change of ["group withdrawal", "account switch", "login replacement", "logout"]) {
  test(`${change} revokes the original binding, including its active stream`, async t => {
    const f = await fixture(t, { shortAccess: true });
    f.chat = () => stream().response;
    const live = await send(f.original);
    if (change === "group withdrawal") f.grants = { replacement: [model] };
    if (change === "account switch") f.id++;
    if (change === "login replacement") f.sid += "-new";
    if (change === "logout") await f.account.logout();
    else await f.account.catalog();
    assert.equal(f.calls[0].signal.aborted, true);
    await assert.rejects(live.text());
    await inactive(f.original);
    assert.equal(f.calls.length, 1);
    if (f.bindings.length) assert.ok(f.bindings[0].secretValue !== f.original.secretValue);
  });
}

for (const action of ["logout", "close"]) {
  test(`${action} fences a delayed Host publication and discards its new listener`, async t => {
    const f = await fixture(t);
    const gate = blockPublication(f);
    f.grants = { [group]: [model, added], extra: [model] };
    const refresh = f.account.catalog();
    const routes = await gate.started;
    const stopped = f.account[action]();
    await inactive(f.original);
    gate.resolve();
    await assert.rejects(refresh, { errorCode: "STARAI_LOGIN_REQUIRED" });
    await stopped;
    for (const route of routes) await inactive(route);
    assert.equal(f.calls.length, 0);
  });
}

test("an unavailable directory withdraws new dispatches but lets an accepted stream finish", async t => {
  const f = await fixture(t);
  const held = stream();
  f.chat = () => held.response;
  const live = await send(f.original);
  f.outage = true;
  await assert.rejects(f.account.catalog(), { errorCode: "STARAI_UNAVAILABLE" });
  assert.deepEqual(f.bindings, []);
  await inactive(f.original);
  held.finish();
  assert.match(await live.text(), /\[DONE\]/);
  assert.equal(f.calls.length, 1);
});

test("a login change discovered outside the catalog cancels the old stream before further dispatch", async t => {
  const f = await fixture(t, { shortAccess: true });
  f.chat = () => stream().response;
  const live = await send(f.original);
  f.sid += "-replacement";
  assert.equal(await f.account.isSignedIn(), true);
  assert.equal(f.calls[0].signal.aborted, true);
  await assert.rejects(live.text());
  await inactive(f.original);
  assert.equal(f.calls.length, 1);
});

for (const withdraw of [false, true]) {
  test(`publication during same-login renewal ${withdraw ? "cancels a removed grant" : "preserves a confirmed pre-dispatch replay"}`, async t => {
    const f = await fixture(t);
    const gate = blockPublication(f);
    f.grants[group] = withdraw ? [model] : [model, other, added];
    const expiry = Promise.withResolvers();
    const requested = Promise.withResolvers();
    const renewed = Promise.withResolvers();
    const renewing = Promise.withResolvers();
    f.chat = () => {
      requested.resolve();
      return f.calls.length === 1 ? expiry.promise : Response.json({ ok: true });
    };
    const chat = status(f.original, other);
    await requested.promise;
    const publication = f.account.catalog();
    await gate.started;
    f.renew = () => { renewing.resolve(); return renewed.promise; };
    expiry.resolve(Response.json({ success: false, code: "AUTH_TOKEN_EXPIRED" }, { status: 401 }));
    if (!withdraw) await renewing.promise;
    gate.resolve();
    const result = Promise.all([publication, chat]);
    setImmediate().then(() => renewed.resolve());
    const [, response] = await result;
    assert.equal(response, withdraw ? 401 : 200);
    assert.equal(f.calls.length, withdraw ? 1 : 2);
    assert.equal(await status(f.original, other), withdraw ? 403 : 200);
  });
}

test("authoritative withdrawal also cancels a previously draining stream", async t => {
  const f = await fixture(t);
  f.chat = () => stream().response;
  const live = await send(f.original, other);
  f.outage = true;
  await assert.rejects(f.account.catalog(), { errorCode: "STARAI_UNAVAILABLE" });
  assert.equal(f.calls[0].signal.aborted, false);
  f.outage = false;
  f.grants[group] = [model];
  await f.account.catalog();
  assert.equal(f.calls[0].signal.aborted, true);
  await assert.rejects(live.text());
  assert.equal(f.calls.length, 1);
});

test("transport diagnostics distinguish cancellation from real faults without payloads or replays", async t => {
  const f = await fixture(t);
  const held = stream();
  f.chat = () => held.response;
  const abort = new AbortController();
  const response = await send(f.original, model, [], abort.signal);
  const disconnected = new Promise(resolve => f.calls[0].signal.addEventListener("abort", resolve, { once: true }));
  abort.abort();
  await assert.rejects(response.text());
  await disconnected;
  await setImmediate();
  assert.deepEqual(f.errors, []);
  f.grants[group] = [model];
  await f.account.catalog();
  const broken = stream();
  f.chat = () => broken.response;
  const partial = await send(f.bindings[0]);
  broken.fail(Object.assign(new Error("fixture-private-response"), { code: "ECONNRESET" }));
  await assert.rejects(partial.text());
  const upstreamAbort = stream();
  f.chat = () => upstreamAbort.response;
  const interrupted = await send(f.bindings[0]);
  upstreamAbort.fail(Object.assign(new Error("fixture-private-abort"), { name: "AbortError", code: "ABORT_ERR" }));
  await assert.rejects(interrupted.text());
  f.chat = () => { throw Object.assign(new Error("fixture-private-request"), { errorCode: "fixture-private-code" }); };
  await assert.rejects(send(f.bindings[0]));
  assert.equal(f.calls.length, 4);
  assert.deepEqual(f.errors.map(e => e.phase), ["pipeline", "pipeline", "submit"]);
  assert.deepEqual(f.errors.map(e => e.code), ["ECONNRESET", "ABORT_ERR", "UNKNOWN"]);
  assert.ok(f.events.some(e => e.removed === 1));
  const diagnostic = JSON.stringify([f.events, f.errors]);
  assert.doesNotMatch(diagnostic, /fixture-private|Bearer|127\.0\.0\.1/);
  assert.ok(!diagnostic.includes(f.original.secretValue));
});
