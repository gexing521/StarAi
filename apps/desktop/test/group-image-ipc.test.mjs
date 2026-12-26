import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { IPC } from "@pi-desktop/shared";

// Load the real IPC registrar without launching Electron's native dialogs.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "electron") {
      return { url: "data:text/javascript,export const dialog = {}, nativeImage = {}", shortCircuit: true };
    }
    if (specifier.startsWith("../services/") && !specifier.endsWith(".ts")) {
      return next(`${specifier}.ts`, context);
    }
    return next(specifier, context);
  },
});
const { registerEmployeesIpc } = await import("../electron/main/ipc/employees-ipc.ts");
hooks.deregister();

function groupHandler(channel = IPC.invoke.groupSend, getHost = () => null) {
  const handlers = new Map();
  registerEmployeesIpc({
    getHost,
    registrar: { handle: (name, handler) => handlers.set(name, handler) },
    groupOrchestrator: { send: async (input) => input },
  });
  return handlers.get(channel);
}

test("group decision IPC checks the session and returns only explicit user decisions", async () => {
  const decisions = groupHandler(IPC.invoke.groupDecisions, () => ({ call: async (method, params) => {
    assert.equal(method, "search.group");
    assert.equal(params.sessionId, "team");
    assert.equal(params.decisions, true);
    return { hits: [
      { messageId: "1", role: "assistant", snippet: "Decision: vendor: demo" },
      { messageId: "2", role: "user", snippet: "Decision: framework: React" },
      { messageId: "3", role: "user", snippet: "Decision: framework: Vue" },
    ] };
  } }));
  await assert.rejects(decisions({ sessionId: " " }), { errorCode: "INVALID_ARGUMENT" });
  assert.deepEqual(await decisions({ sessionId: "team" }), [{ messageId: "2", text: "framework: React" }]);
});

const image = { name: "image.png", path: "/repo/image.png", kind: "image", mimeType: "image/png", localReference: "selected" };

test("group IPC forwards structured image metadata for sends, image-only input and edits", async () => {
  const send = groupHandler();
  for (const text of ["@林澈 review", ""]) {
    const payload = { sessionId: "group", text, attachments: [image] };
    const request = await send(payload);
    assert.deepEqual(request.attachments, [image]);
    assert.equal(request.text, text);
  }
  const replay = { ...image, path: "attachments/" + "a".repeat(64), inlinePath: "@/repo/image.png" };
  delete replay.localReference;
  const edit = await send({ sessionId: "group", text: "review", attachments: [replay], truncateFromMessageId: "user" });
  assert.equal(edit.truncateFromMessageId, "user");
  assert.deepEqual(edit.attachments, [replay]);
});

test("group IPC rejects empty sends and malformed attachment lists", async () => {
  const send = groupHandler();
  await assert.rejects(send({ sessionId: "group", text: "", attachments: [] }), { errorCode: "INVALID_ARGUMENT" });
  for (const attachments of ["bad", [null], [{ ...image, path: "" }], [{ ...image, kind: "session" }], [{ ...image, localReference: 1 }]]) {
    await assert.rejects(send({ sessionId: "group", text: "review", attachments }), { errorCode: "INVALID_ARGUMENT" });
  }
});

test("group IPC accepts literal quotes without allowing a file path on them", async () => {
  const send = groupHandler();
  const quote = { kind: "quote", path: "", name: "Quote", text: "@all /skill:old" };
  const payload = { sessionId: "group", text: "explain", attachments: [quote, image] };
  assert.deepEqual((await send(payload)).attachments, [quote, image]);
  await assert.rejects(send({ ...payload, text: "", attachments: [quote] }), { errorCode: "INVALID_ARGUMENT" });
  await assert.rejects(send({ ...payload, attachments: [{ ...quote, path: "secret" }] }), { errorCode: "INVALID_ARGUMENT" });
});

test("upgrading a running chat is rejected under the session lease, then succeeds when idle", async () => {
  const handlers = new Map();
  let busy = true;
  let locked = false;
  let writes = 0;
  const host = { async call(method) {
    assert.equal(locked, true);
    if (method === "session.get") return { session: { id: "s", sessionKind: "employee", employeeId: "eng" } };
    assert.equal(method, "session.updateGroupConfig");
    writes++;
    return { session: { id: "s", sessionKind: "group" } };
  } };
  registerEmployeesIpc({
    registrar: { handle: (name, handler) => handlers.set(name, handler) },
    getHost: () => host, sendToRenderer() {},
    isSessionBusy: () => busy,
    acquireSessionOperation: async () => { locked = true; return () => { locked = false; }; },
  });
  const upgrade = () => handlers.get(IPC.invoke.sessionUpgradeToGroup)({
    sessionId: "s", groupConfig: { memberIds: ["pm"], mode: "discuss" },
  });
  await assert.rejects(upgrade(), { errorCode: "AGENT_BUSY" });
  assert.equal(writes, 0);
  assert.equal(locked, false);
  busy = false;
  assert.deepEqual((await upgrade()).groupConfig.memberIds, ["eng", "pm"]);
  assert.equal(writes, 1);
  assert.equal(locked, false);
});

test("goal IPC cancels only its own planning request, rejects duplicate IDs and forwards work, not authority", async () => {
  const handlers = new Map();
  const subagents = ["lead", "writer"].map(id => ({ id, name: id, role: "Copywriter", enabled: true, tools: ["Read"] }));
  const goalPlan = { leaderId: "lead", tasks: [{ id: "t1", assignee: "writer", title: "Draft a name", dependsOn: [], outputs: [] }] };
  const started = Promise.withResolvers();
  let quit;
  registerEmployeesIpc({
    registrar: { handle: (name, handler) => handlers.set(name, handler) }, onQuit: fn => { quit = fn; },
    getHost: () => ({ call: async method => { assert.equal(method, "agents.list"); return { subagents }; } }),
    goalPlanner: { resolveProvider: async () => ({}), completeTurn: async (_p, _c, _t, { signal }) => {
      started.resolve(signal);
      await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      return { text: JSON.stringify(goalPlan) };
    } },
  });
  const plan = handlers.get(IPC.invoke.groupPlanGoal);
  const cancel = handlers.get(IPC.invoke.groupCancelGoal);
  const request = { goal: "Suggest a name", requestId: "one" };
  await assert.rejects(plan({ ...request, requestId: "" }), { errorCode: "INVALID_ARGUMENT" });
  const pending = plan(request);
  const signal = await started.promise;
  await assert.rejects(plan(request), { errorCode: "INVALID_ARGUMENT" });
  await cancel({ requestId: "two" });
  assert.equal(signal.aborted, false);
  await cancel({ requestId: "one" });
  await assert.rejects(pending, { errorCode: "GROUP_SUPERSEDED" });
  const next = plan(request);
  quit();
  await assert.rejects(next, { errorCode: "GROUP_SUPERSEDED" });
  const result = await groupHandler()({ sessionId: "new", text: request.goal, goalPlan, routine: { isCurrent: true } });
  assert.deepEqual(result.goalPlan, goalPlan);
  assert.equal(result.routine, undefined);
});

test("goal planning accepts only bounded file categories and never forwards names, paths or file bodies", async () => {
  const handlers = new Map();
  const subagents = ["lead", "writer"].map(id => ({ id, name: id, role: "Copywriter", enabled: true, tools: ["Read"] }));
  const calls = [];
  registerEmployeesIpc({
    registrar: { handle: (name, handler) => handlers.set(name, handler) },
    getHost: () => ({ call: async () => ({ subagents }) }),
    goalPlanner: { resolveProvider: async () => ({}), completeTurn: async (_provider, context) => {
      calls.push(context);
      return { text: JSON.stringify({ leaderId: "lead", tasks: [
        { id: "t1", title: "Compare options", assignee: "writer", dependsOn: [], outputs: [] },
      ] }) };
    } },
  });
  const plan = handlers.get(IPC.invoke.groupPlanGoal);
  const input = { requestId: "plan-with-files", goal: "Compare options" };
  for (const inputTypes of [["/private/file.pdf"], ["image", null], { name: "private" }, ["bogus"], Array(21).fill("file")]) {
    await assert.rejects(plan({ ...input, inputTypes }), { errorCode: "INVALID_ARGUMENT" });
  }
  assert.equal(calls.length, 0);
  const inputTypes = ["pdf", "image", "video", "document", "audio", "spreadsheet", "file"];
  await plan({ ...input, inputTypes, attachments: [{ name: "private.txt", path: "/private/file", data: "secret" }] });
  assert.equal(calls.length, 1);
  const payload = JSON.parse(calls[0].messages[0].content);
  assert.deepEqual(payload.inputTypes, inputTypes);
  assert.equal(payload.outputRoot, "session");
  assert.doesNotMatch(JSON.stringify(calls), /private|secret/i);
  assert.equal(calls[0].tools, undefined);
});

test("goal IPC reports stable categories and bounded diagnostics, never provider messages or private paths", async () => {
  const handlers = new Map();
  const failures = [];
  const subagents = ["lead", "writer"].map(id => ({ id, name: id, role: "Copywriter", enabled: true, tools: ["Read"] }));
  const failure = Object.assign(new Error("Private provider response"), {
    data: { errorCode: "PROVIDER_RATE_LIMITED", providerStatus: 429, phase: "request", body: "Private body" },
  });
  registerEmployeesIpc({
    registrar: { handle: (name, handler) => handlers.set(name, handler) },
    getHost: () => ({ call: async () => ({ subagents }) }),
    goalPlanner: { resolveProvider: async () => ({}), completeTurn: async () => { throw failure; },
      onFailure: detail => failures.push(detail) },
  });
  const plan = handlers.get(IPC.invoke.groupPlanGoal);
  const input = { requestId: "one", goal: "Private task", projectPath: "/private/project" };
  await assert.rejects(plan(input), error => error.errorCode === "PROVIDER_RATE_LIMITED" &&
    !error.data && !error.message.includes("Private"));
  failure.data.errorCode = "unknown_private_token";
  await assert.rejects(plan(input), { errorCode: "INTERNAL" });
  await assert.rejects(plan({ requestId: "one", goal: "Create an HTML page" }), { errorCode: "GROUP_GOAL_NEEDS_ENGINEER" });
  assert.deepEqual(failures, [
    { code: "PROVIDER_RATE_LIMITED", providerStatus: 429, phase: "request" },
    { code: "INTERNAL", providerStatus: 429, phase: "request" },
    { code: "GROUP_GOAL_NEEDS_ENGINEER" },
  ]);
});
