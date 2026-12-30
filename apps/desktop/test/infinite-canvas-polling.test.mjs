import assert from "node:assert/strict";
import test from "node:test";
import { CanvasMcp } from "../electron/main/infinite-canvas-mcp.ts";
import { CanvasPolling } from "../electron/main/infinite-canvas-polling.ts";

const status = "generation_get_status";
const flow = "canvas_create_generation_flow";
const response = body => ({ content: [{ type: "text", text: JSON.stringify(body) }] });
const nodes = (...nodeIds) => ({ scope: "canvas", nodeIds });

function fixture(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100_000 });
  const polling = new CanvasPolling();
  const controller = new AbortController();
  const check = args => polling.before(args, controller.signal);
  const tick = ms => t.mock.timers.tick(ms);
  const submitted = (id, mode) => polling.observe(flow, { mode, autoRun: true }, response({ submittedNodeIds: [id] }));
  return { polling, controller, check, tick, submitted };
}

async function pending(promise) {
  const marker = Symbol();
  assert.equal(await Promise.race([promise, new Promise(resolve => setImmediate(resolve, marker))]), marker);
}

test("first status is due 20s after submitting an image or 60s after submitting a video", async t => {
  const { check, submitted, tick } = fixture(t);
  submitted("frame");
  submitted("shot", "video");
  tick(5_000);
  const image = check(nodes("frame"));
  const video = check(nodes("shot"));
  await check(nodes("other"));
  tick(14_999);
  await pending(image);
  tick(1);
  await image;
  tick(39_999);
  await pending(video);
  tick(1);
  await video;
});

test("reordered, overlapping and unfiltered checks share the submitted nodes' deadlines", async t => {
  const { check, polling, tick } = fixture(t);
  polling.observe("canvas_apply_ops", { ops: [
    { type: "run_generation", nodeId: "img", mode: "image" },
    { type: "run_generation", nodeId: "clip" },
  ] }, response({ submittedNodeIds: ["img", "clip"], nodes: [{ id: "clip", type: "video" }] }));
  const checks = [nodes("clip", "img"), { ...nodes("img", "clip"), limit: 1 }, {}, nodes()].map(check);
  tick(59_999);
  for (const promise of checks) await pending(promise);
  tick(1);
  await Promise.all(checks);
});

test("existing jobs adopt intervals from status and stop waiting on terminal results", async t => {
  const { check, polling, tick } = fixture(t);
  await check(nodes("img", "clip"));
  polling.observe(status, nodes("img", "clip"), response({ tasks: [
    { id: "img", kind: "image", status: "running" },
    { id: "clip", kind: "video", status: "queued" },
  ] }));
  const mixed = check(nodes("img", "clip"));
  tick(1_000);
  polling.completed("clip");
  await check(nodes("clip"));
  tick(18_999);
  await pending(mixed);
  tick(1);
  await mixed;
  polling.observe(status, nodes("img"), { tasks: [{ id: "img", kind: "image", status: "running" }] });
  const next = check(nodes("img"));
  tick(19_999);
  await pending(next);
  tick(1);
  await next;
  polling.observe(status, nodes("img"), response({ tasks: [{ id: "img", kind: "image", status: "succeeded" }] }));
  await check({});
});

test("known completion wakes every pending waiter and cancellation rejects without advancing time", async t => {
  const { check, polling, controller, submitted } = fixture(t);
  submitted("clip", "video");
  const pendingChecks = [check(nodes("clip")), check({})];
  polling.completed("clip");
  await Promise.all(pendingChecks);
  await check(nodes("clip"));
  submitted("clip", "video");
  const waiting = check(nodes("clip"));
  await pending(waiting);
  controller.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  await assert.rejects(check(nodes("other")), { name: "AbortError" });
});

test("drafts, other tools, other media and other turns do not acquire a delay", async t => {
  const { check, polling, controller, submitted } = fixture(t);
  polling.observe(flow, { autoRun: false }, response({ createdNodeIds: ["draft"] }));
  polling.observe("canvas_get_state", {}, response({ submittedNodeIds: ["draft"] }));
  polling.observe(status, {}, { content: [{ type: "text", text: "not-json" }] });
  submitted("narration", "audio");
  await check({});
  submitted("clip", "video");
  await new CanvasPolling().before(nodes("clip"), controller.signal);
  polling.observe(status, {}, response({ tasks: [{ id: "clip", status: "failed", kind: "video" }] }));
  await check({});
});

test("workbench task queries are scoped separately from canvas nodes", async t => {
  const { check, polling, tick } = fixture(t);
  polling.observe(status, { scope: "video" }, response({ tasks: [
    { source: "video", kind: "video", id: "export", status: "running" },
  ] }));
  await check(nodes("export"));
  await check({ scope: "image" });
  await check({ taskId: "other" });
  const query = check({ taskId: "export" });
  tick(59_999);
  await pending(query);
  tick(1);
  await query;
});

test("a parallel status response cannot extend an existing wait beyond one interval", async t => {
  const { check, polling, submitted, tick } = fixture(t);
  submitted("clip", "video");
  submitted("frame", "image");
  const waiting = check(nodes("clip", "frame"));
  tick(15_000);
  polling.observe(status, nodes("clip"), response({ tasks: [{ id: "clip", kind: "video", status: "running" }] }));
  polling.observe("canvas_apply_ops", {}, response({ deletedNodeIds: ["frame"] }));
  tick(44_999);
  await pending(waiting);
  tick(1);
  await waiting;
  const next = check(nodes("clip"));
  await pending(next);
  polling.observe(status, nodes("clip"), response({ tasks: [{ id: "clip", kind: "video", status: "cancelled" }] }));
  await next;
});

test("MCP waits before opening the transport, rechecks admission and stops on cancellation or a board switch", async t => {
  const { tick } = fixture(t);
  const mcp = new CanvasMcp();
  const calls = [];
  const read = "canvas_get_state";
  t.mock.method(globalThis, "fetch", async (_, { body }) => {
    const { id, method, params } = JSON.parse(body);
    if (!id) return new Response(null, { status: 202 });
    let result = {};
    if (method === "tools/list") result = { tools: [status, read].map(name => ({ name, inputSchema: { type: "object" } })) };
    if (method === "tools/call") {
      calls.push(params.name);
      result = response(params.name === status ? { tasks: [{ id: "clip", kind: "video", status: "running" }] } : { nodes: [] });
    }
    return Response.json({ id, jsonrpc: "2.0", result });
  });
  const binding = { sessionId: "chat", projectId: "board", projectPath: null, clientId: "client",
    visible: () => true, service: { url: "http://127.0.0.1:1234", token: "fixture" } };
  mcp.present(binding);
  t.after(() => mcp.present());
  let active = true;
  const call = (name, args = {}) => mcp.call({ mode: "agent", sessionId: "chat", turnId: "turn",
    toolName: "mcp_0canvas_" + name, args }, null, () => active);
  for (const end of ["cancel", "switch"]) {
    assert.ok(await mcp.capture("chat")("turn"));
    calls.length = 0;
    await call(status, nodes("clip"));
    const second = call(status, nodes("clip"));
    const duplicate = call(status, nodes("clip"));
    assert.ok(mcp.background());
    assert.equal(mcp.capture("chat"), undefined);
    assert.equal(mcp.preparePrompt("chat"), undefined);
    assert.equal(mcp.resume("unrelated"), false);
    tick(59_999);
    await pending(second);
    await call(read);
    assert.deepEqual(calls, [status, read]);
    tick(1);
    assert.deepEqual(await second, await duplicate);
    assert.deepEqual(calls, [status, read, status]);

    assert.ok(mcp.resume("chat"));
    const final = call(status, nodes("clip"));
    await pending(final);
    assert.ok(mcp.background());
    if (end === "cancel") {
      mcp.cancel("chat");
      assert.ok(mcp.resume("chat"));
    } else mcp.present({ ...binding, projectId: "elsewhere" });
    await assert.rejects(final, end === "cancel" ? { code: "TOOL_ABORTED" } : { errorCode: "CANVAS_CHANGED" });
    assert.deepEqual(calls, [status, read, status]);
  }
  assert.ok(await mcp.capture("chat")("turn"));
  calls.length = 0;
  await call(status, nodes("clip"));
  const expired = call(status, nodes("clip"));
  active = false;
  tick(60_000);
  await assert.rejects(expired, { code: "TOOL_ABORTED" });
  assert.deepEqual(calls, [status]);
});
