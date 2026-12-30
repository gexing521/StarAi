import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { STARAI_REFRESH, StarAiSession } from "../electron/main/star-ai-session.ts";
import { createStarAiTransport } from "../electron/main/star-ai-transport.ts";

const route = { accountId: 42, group: "default", model: "gpt-6.3-astra" };
const body = { stream: true, messages: [{ role: "user", content: "Hello" }] };
const login = (token, id = 42, sid = "login") => Response.json({ success: true, data: {
  access_token: token, access_expires_at: Math.floor(Date.now() / 1000) + 900,
  user: { id }, session: { sid },
} });
const expired = () => Response.json({ success: false, code: "AUTH_TOKEN_EXPIRED" }, { status: 401 });
const stream = () => new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });

function fixture(chat, renew = () => login("fresh")) {
  const calls = [];
  let logins = 0;
  const session = new StarAiSession(async (url, init) => {
    if (new URL(url).pathname === STARAI_REFRESH) return ++logins === 1 ? login("old") : renew();
    assert.equal(new URL(url).pathname, "/pg/chat/completions");
    calls.push({ auth: init.headers.get("Authorization"), body: init.body, accept: init.headers.get("Accept") });
    return chat(calls.length);
  }, async () => true);
  return { session, calls, renewals: () => logins - 1,
    send: (signal = new AbortController().signal) => session.submitChat(route, body, signal) };
}

test("managed loopback chat transparently recovers an expired login before streaming", async (t) => {
  const f = fixture(n => n === 1 ? expired() : stream());
  const transport = createStarAiTransport((route, body, signal) => f.session.submitChat(route, body, signal));
  t.after(() => transport.close());
  const binding = await transport.bind({ accountId: 42, group: route.group, models: [route.model] });
  binding.commit();
  const result = await fetch(`${binding.baseUrl}/chat/completions`, {
    method: "POST", headers: { Authorization: `Bearer ${binding.secretValue}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, model: route.model }),
  });
  assert.equal(result.status, 200);
  assert.equal(await result.text(), "data: [DONE]\n\n");
  assert.equal(f.renewals(), 1);
  assert.deepEqual(f.calls.map(c => c.auth), ["Bearer old", "Bearer fresh"]);
  assert.deepEqual(f.calls[1], { ...f.calls[0], auth: "Bearer fresh" });
});

test("concurrent expired chats share renewal and a late rejection reuses the new login", async () => {
  const late = Promise.withResolvers();
  const f = fixture(n => n === 3 ? late.promise : n < 3 ? expired() : stream());
  const [a, b, c] = [f.send(), f.send(), f.send()];
  const results = await Promise.all([a, b]);
  late.resolve(expired());
  results.push(await c);
  assert.deepEqual(results.map(r => r.status), [200, 200, 200]);
  assert.equal(f.renewals(), 1);
  assert.deepEqual(f.calls.slice(3).map(c => c.auth), Array(3).fill("Bearer fresh"));
});

test("large chats preserve effort, replay the same gzip body on expiry and never retry a size or encoding rejection", async () => {
  const large = { ...body, reasoning_effort: "max", messages: [{ role: "user", content: "tool output ".repeat(9000) }] };
  const f = fixture(n => n === 1 ? expired() : stream());
  const signal = new AbortController().signal;
  assert.equal((await f.session.submitChat(route, large, signal)).status, 200);
  assert.equal(f.calls.length, 2);
  assert.equal(typeof f.calls[0].body, "object");
  assert.deepEqual(f.calls[0].body, f.calls[1].body);
  assert.deepEqual(JSON.parse(gunzipSync(f.calls[0].body).toString()), { ...large, model: route.model, group: route.group });
  for (const status of [413, 415]) {
    const reject = fixture(() => new Response(null, { status }));
    assert.equal((await reject.session.submitChat(route, large, signal)).status, status);
    assert.equal(reject.calls.length, 1);
  }
  const offline = fixture(() => { throw new Error("network failure"); });
  await assert.rejects(offline.session.submitChat(route, large, signal), /network failure/);
  assert.equal(offline.calls.length, 1);
});

test("transport timings distinguish the allowed replay and sink faults do not affect the stream", async () => {
  const f = fixture(n => n === 1 ? expired() : stream());
  const events = [];
  const result = await f.session.submitChat(route, { ...body, content: "x".repeat(65536) },
    new AbortController().signal, undefined, event => {
      events.push(event);
      throw new Error("unavailable log");
    });
  assert.equal(await result.text(), "data: [DONE]\n\n");
  assert.deepEqual(events.map(e => [e.status, e.replay, e.encoding]), [[401, false, "gzip"], [200, true, "gzip"]]);
  assert.equal(events[0].wireBytes, events[1].wireBytes);
  assert.equal(events[1].compressMs, 0);
  assert.equal(events[1].serializeMs, 0);
});

test("cancelling or signing out while a large chat is being prepared prevents submission", async () => {
  for (const logout of [false, true]) {
    const f = fixture(stream);
    const abort = new AbortController();
    await f.session.session();
    const pending = f.session.submitChat(route, { content: "x".repeat(100000) }, abort.signal);
    // The cached session resolves first. Asynchronous compression is still pending.
    await Promise.resolve();
    if (logout) f.session.forget();
    else abort.abort();
    await assert.rejects(pending, logout ? { errorCode: "STARAI_LOGIN_REQUIRED" } : { name: "AbortError" });
    assert.equal(f.calls.length, 0);
  }
});

test("a simultaneous login renewal during compression can only replace credentials on the same login", async () => {
  for (const replacement of [false, true]) {
    let logins = 0;
    const auth = [];
    const serialized = Promise.withResolvers();
    const account = new StarAiSession(async (url, init) => {
      if (!url.endsWith(STARAI_REFRESH)) {
        auth.push(init.headers.get("Authorization"));
        return stream();
      }
      if (++logins > 1) return login("fresh", 42, replacement ? "replacement" : "login");
      const initial = await login("old").json();
      initial.data.access_expires_at = Date.now() / 1000 + 20;
      return Response.json(initial);
    }, async () => true);
    const pending = account.submitChat(route, {
      content: { toJSON() { serialized.resolve(); return "x".repeat(100000); } },
    }, new AbortController().signal);
    await serialized.promise;
    await account.session();
    if (replacement) await assert.rejects(pending, { errorCode: "STARAI_LOGIN_REQUIRED" });
    else assert.equal((await pending).status, 200);
    assert.deepEqual(auth, replacement ? [] : ["Bearer fresh"]);
  }
});

test("a second expiry stops without another renewal or third submission", async () => {
  const f = fixture(expired);
  assert.equal((await f.send()).status, 401);
  assert.equal(f.renewals(), 1);
  assert.equal(f.calls.length, 2);
});

test("only the bounded pre-dispatch expiry envelope authorizes a replay", async () => {
  for (const response of [
    Response.json({ success: false, code: "AUTH_SESSION_REVOKED" }, { status: 401 }),
    Response.json({ error: { code: "AUTH_TOKEN_EXPIRED" } }, { status: 401 }),
    Response.json({ success: true, code: "AUTH_TOKEN_EXPIRED" }, { status: 401 }),
    Response.json({ success: false, code: "AUTH_TOKEN_EXPIRED" }, { status: 403 }),
    Response.json({ success: false, code: "AUTH_TOKEN_EXPIRED", message: "a".repeat(17000) }, { status: 401 }),
    new Response("AUTH_TOKEN_EXPIRED", { status: 401 }),
    new Response("{", { status: 401, headers: { "Content-Type": "application/json" } }),
  ]) {
    const f = fixture(() => response);
    assert.equal((await f.send()).status, response.status);
    assert.equal(f.renewals(), 0);
    assert.equal(f.calls.length, 1);
  }
});

test("failed renewal, a changed account or a different login never receive the chat", async () => {
  for (const renew of [() => new Response(null, { status: 401 }), () => login("new", 43), () => login("new", 42, "other")]) {
    const f = fixture(expired, renew);
    await assert.rejects(f.send(), { errorCode: "STARAI_LOGIN_REQUIRED" });
    assert.equal(f.calls.length, 1);
  }
});

test("logout and cancellation during renewal fence the pending replay", async () => {
  for (const logout of [true, false]) {
    const abort = new AbortController();
    const f = fixture(expired, () => {
      if (logout) f.session.forget();
      else abort.abort();
      return login("fresh");
    });
    await assert.rejects(f.send(abort.signal), logout ? { errorCode: "STARAI_LOGIN_REQUIRED" } : { name: "AbortError" });
    assert.equal(f.calls.length, 1);
  }
});

test("retired transport drains in-flight streams while rejecting new requests and logs pipeline faults", async (t) => {
  const errors = [];
  const hold = Promise.withResolvers();
  const reqId = "20261219084500123456789AbCdEfGhIjKlMnOp";
  const transport = createStarAiTransport(async (r) => {
    if (r.model === "gpt-6.3-astra") {
      return new Response(new ReadableStream({
        async start(controller) {
          controller.enqueue(new TextEncoder().encode("data: first\n\n"));
          await hold.promise;
          controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
          controller.close();
        },
      }), { headers: { "Content-Type": "text/event-stream", "X-Oneapi-Request-Id": reqId } });
    }
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: partial\n\n"));
        controller.error(Object.assign(new Error("upstream reset"), { code: "ECONNRESET" }));
      },
    }), { headers: { "Content-Type": "text/event-stream", "X-Oneapi-Request-Id": reqId } });
  }, { onError: (error) => errors.push(error) });
  t.after(() => transport.close());
  const binding = await transport.bind({ accountId: 42, group: "default", models: ["gpt-6.3-astra", "broken-stream"] });
  binding.commit();

  const live = await fetch(`${binding.baseUrl}/chat/completions`, {
    method: "POST", headers: { Authorization: `Bearer ${binding.secretValue}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, model: "gpt-6.3-astra" }),
  });
  assert.equal(live.status, 200);
  assert.equal(live.headers.get("X-Oneapi-Request-Id"), reqId);
  transport.retire();
  const rejected = await fetch(`${binding.baseUrl}/chat/completions`, {
    method: "POST", headers: { Authorization: `Bearer ${binding.secretValue}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, model: "gpt-6.3-astra" }),
  });
  assert.equal(rejected.status, 401);
  hold.resolve();
  assert.equal(await live.text(), "data: first\n\ndata: [DONE]\n\n");

  const next = await transport.bind({ accountId: 42, group: "default", models: ["broken-stream"] });
  next.commit();
  const failing = await fetch(`${next.baseUrl}/chat/completions`, {
    method: "POST", headers: { Authorization: `Bearer ${next.secretValue}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, model: "broken-stream" }),
  });
  await assert.rejects(() => failing.text());
  assert.ok(errors.some((e) => e.phase === "pipeline" && e.requestId === reqId));
});
