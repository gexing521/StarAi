import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { CanvasGenerations } from "../electron/main/infinite-canvas-generations.ts";
import { CanvasMcp } from "../electron/main/infinite-canvas-mcp.ts";

const flow = "canvas_create_generation_flow";
const start = { autoRun: true, mode: "image", prompt: "offline fixture" };
const aborted = { name: "AbortError" };
const freshSignal = () => new AbortController().signal;
const receipt = (kind = "image", slots = ["slot"]) => ({ id: crypto.randomUUID(), nodeId: kind + "-node", kind, slots });
const payload = ({ kind, nodeId, id, slots }, slot = slots[0]) => ({ kind, desktopRun: { nodeId, id, slot } });
const reply = (runs, fields) => ({ content: [{ type: "text", text: JSON.stringify({
  projectId: "board", submittedNodeIds: runs.map(run => run.nodeId), desktopRuns: runs, ...fields,
}) }] });

function clock(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  // Node's timer mocks change the default export. Also update named ESM imports.
  syncBuiltinESMExports();
  t.after(() => { t.mock.timers.reset(); syncBuiltinESMExports(); });
  return ms => t.mock.timers.tick(ms);
}

test("guest submissions have no implicit Agent approval even when they claim consent", async () => {
  const mcp = new CanvasMcp();
  for (const input of [null, { kind: "video", autoRun: true, agent: true, confirm: true }]) {
    assert.equal(await mcp.claimGeneration(input, freshSignal()), undefined);
  }
  await assert.rejects(mcp.claimGeneration(payload(receipt()), freshSignal()), aborted);
});

test("an early guest request waits for the matching private receipt, one claim per slot", async t => {
  const tick = clock(t);
  const runs = new CanvasGenerations();
  const r = receipt("image", ["first", "second"]);
  const wire = Promise.withResolvers();
  const result = runs.dispatch(flow, { ...start, count: 2 }, "board", () => {}, () => wire.promise);
  const first = runs.claim(payload(r), freshSignal());
  wire.resolve(reply([r]));
  assert.deepEqual(JSON.parse((await result).content[0].text), { projectId: "board", submittedNodeIds: [r.nodeId] });
  const approve = await first;
  await assert.rejects(runs.claim(payload(r), freshSignal()), aborted);
  await assert.rejects(runs.claim(payload(r, "third"), freshSignal()), aborted);
  const next = await runs.claim(payload(r, "second"), freshSignal());
  const accepted = Promise.all([approve(), next()]);
  tick(4_999);
  assert.equal(await Promise.race([accepted, new Promise(resolve => setImmediate(resolve, "waiting"))]), "waiting");
  tick(1);
  assert.deepEqual(await accepted, [true, true]);
  assert.equal(await runs.settled(r.id), r.nodeId);
  assert.equal(await runs.settled(r.id), undefined);
});

test("a failed tool call cannot authorize an early guest request", async () => {
  const runs = new CanvasGenerations();
  const wire = Promise.withResolvers();
  const result = runs.dispatch(flow, start, "board", () => {}, () => wire.promise);
  const claim = runs.claim(payload(receipt()), freshSignal());
  wire.reject(Error("transport failed"));
  await Promise.all([assert.rejects(result, /transport failed/), assert.rejects(claim, aborted)]);
});

test("drafts, reads, wrong boards or nodes, mismatched modes and excessive slots grant nothing", async () => {
  const runs = new CanvasGenerations();
  for (const [name, args, r, fields] of [
    [flow, { ...start, autoRun: false }, receipt()],
    ["canvas_get_state", {}, receipt()],
    [flow, start, receipt(), { projectId: "other" }],
    [flow, start, receipt(), { submittedNodeIds: ["other"] }],
    [flow, start, receipt("video")],
    [flow, { ...start, count: 1 }, receipt("image", ["a", "b"])],
    [flow, { ...start, mode: "video" }, receipt("video", ["a", "b"])],
    ["canvas_apply_ops", { ops: [{ type: "run_generation", nodeId: "other" }] }, receipt()],
  ]) {
    await runs.dispatch(name, args, "board", () => {}, async () => reply([r], fields));
    await assert.rejects(runs.claim(payload(r), freshSignal()), aborted);
  }
});

test("existing nodes require a matching slot, kind and node before approval, and a live turn at submission", async t => {
  const tick = clock(t);
  const runs = new CanvasGenerations();
  const video = receipt("video", [""]);
  const text = receipt("text");
  const ops = [video, text].map(r => ({ type: "run_generation", nodeId: r.nodeId, mode: r.kind }));
  let live = true;
  const current = () => { if (!live) throw Error("turn expired"); };
  await runs.dispatch("canvas_apply_ops", { ops }, "board", current, async () => reply([video, text]));
  const request = payload(video);
  for (const rejected of [null, {}, { ...request.desktopRun, nodeId: text.nodeId }, { ...request.desktopRun, slot: "other" }]) {
    await assert.rejects(runs.claim({ ...request, desktopRun: rejected }, freshSignal()), aborted);
  }
  await assert.rejects(runs.claim({ ...request, kind: "audio" }, freshSignal()), aborted);
  await assert.rejects(runs.claim({ ...request, count: 2 }, freshSignal()), aborted);
  assert.equal(await (await runs.claim(payload(text), freshSignal()))(), true);
  const approve = await runs.claim(request, freshSignal());
  const approval = approve();
  tick(4_999);
  live = false;
  tick(1);
  await assert.rejects(approval, aborted);
});

test("receipt settlement invalidates unused slots and an approval in the cancellation window", async t => {
  const tick = clock(t);
  const runs = new CanvasGenerations();
  const r = receipt("image", ["a", "b"]);
  await runs.dispatch(flow, { ...start, count: 2 }, "board", () => {}, async () => reply([r]));
  const approve = await runs.claim(payload(r), freshSignal());
  const approval = approve();
  assert.equal(await runs.settled(r.id), r.nodeId);
  await assert.rejects(runs.claim(payload(r, "b"), freshSignal()), aborted);
  tick(5_000);
  await assert.rejects(approval, aborted);
});

test("only a Host-admitted MCP generation grants a live claim, revoked by cancel, replacement or switching boards", async t => {
  clock(t);
  const mcp = new CanvasMcp();
  const binding = { sessionId: "chat", projectId: "board", projectPath: null, clientId: "client", visible: () => true,
    service: { url: "http://127.0.0.1:1234", token: "fixture" } };
  let r;
  t.mock.method(globalThis, "fetch", async (_, { body }) => {
    const { id, method } = JSON.parse(body);
    if (!id) return new Response(null, { status: 202 });
    let result = {};
    if (method === "tools/list") result = { tools: [flow, "canvas_get_state"].map(name => ({ name, inputSchema: { type: "object" } })) };
    if (method === "tools/call") result = reply([r]);
    return Response.json({ id, jsonrpc: "2.0", result });
  });
  t.after(() => mcp.present());
  const call = (sessionId, allowed) => mcp.call({ sessionId, mode: "agent", turnId: "current",
    toolName: "mcp_0canvas_" + flow, args: start }, null, () => allowed);
  for (const reason of ["cancel", "replace", "switch", "request"]) {
    mcp.present(binding);
    assert.ok(await mcp.capture("chat")("current"));
    r = receipt();
    const input = payload(r);
    await assert.rejects(call("other", true), { errorCode: "CANVAS_CHANGED" });
    await assert.rejects(call("chat", false), { code: "TOOL_ABORTED" });
    await assert.rejects(mcp.claimGeneration(input, freshSignal()), aborted);
    const output = await call("chat", true);
    assert.ok(!JSON.stringify(output).includes(r.id));
    assert.equal(await mcp.claimGeneration({ kind: "image", confirm: true }, freshSignal()), undefined);
    const controller = new AbortController();
    const claim = await mcp.claimGeneration(input, controller.signal);
    const submission = assert.rejects(claim.approve(), aborted);
    if (reason === "cancel") mcp.cancel("chat");
    if (reason === "switch") mcp.present({ ...binding, projectId: "other" });
    if (reason === "replace") await mcp.capture("chat")("next");
    if (reason === "request") controller.abort();
    await submission;
    assert.ok(claim.signal.aborted);
    await assert.rejects(mcp.claimGeneration(input, freshSignal()), aborted);
  }
});

test("the editor releases a whole batch only after removing its withdrawal control", async t => {
  const { beforeSubmission, withdrawalSeconds } = await import("../../../scripts/infinite-canvas/cancel-state.ts");
  const tick = clock(t);
  t.mock.method(performance, "now", () => Date.now());
  const runs = new CanvasGenerations();
  const r = receipt("image", ["first", "second"]);
  const signal = freshSignal();
  await runs.dispatch(flow, { ...start, count: 2 }, "board", () => {}, async () => reply([r]));
  const first = beforeSubmission(r, signal);
  const check = first.then(() => assert.equal(withdrawalSeconds(r.nodeId), 0));
  assert.equal(withdrawalSeconds(r.nodeId), 5);
  tick(4_999);
  assert.equal(withdrawalSeconds(r.nodeId), 1);
  assert.equal(beforeSubmission(r, signal), first);
  tick(1);
  await check;
  for (const slot of r.slots) {
    const approve = await runs.claim(payload(r, slot), signal);
    assert.equal(await approve(), true, "main must not add a second countdown");
  }
  assert.equal(beforeSubmission(r, signal), first, "late slots cannot reopen the window");
});

test("withdrawal before submission prevents every slot from reaching the transport", async t => {
  const { beforeSubmission, withdrawalSeconds } = await import("../../../scripts/infinite-canvas/cancel-state.ts");
  const tick = clock(t);
  t.mock.method(performance, "now", () => Date.now());
  for (const kind of ["image", "video"]) {
    const r = receipt(kind);
    const controller = new AbortController();
    const waiting = beforeSubmission(r, controller.signal);
    tick(4_999);
    controller.abort();
    await assert.rejects(waiting, aborted);
    tick(30_000);
    assert.equal(withdrawalSeconds(r.nodeId), 0);
  }
});
