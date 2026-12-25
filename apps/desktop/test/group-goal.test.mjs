import assert from "node:assert/strict";
import test from "node:test";
import { goalMemberIds, MAX_GROUP_GOAL_LENGTH } from "@pi-desktop/shared";
import { goalCoordination, proposeGoal, validateGoal } from "../electron/main/services/group-goal.ts";

const expert = (id, role) => ({ id, name: id, role, displayName: id, description: "Private profile text", tools: ["Read"], enabled: true });
const roster = [expert("lead", "Product Director"), expert("writer", "Copywriter"), expert("research", "Research Analyst")];
const task = { id: "t1", title: "Research alternatives", assignee: "research", dependsOn: [], outputs: [] };
const plan = { leaderId: "lead", tasks: [task, { ...task, id: "t2", title: "Draft comparison", assignee: "writer", dependsOn: ["t1"] }] };
const goal = "Compare three providers";
const config = { memberIds: goalMemberIds(plan), leaderId: "lead", mode: "handoff", continuousHandoff: false };
const invalid = { errorCode: "INVALID_ARGUMENT" };

test("a goal uses one tool-free completion, no profile bodies, and only eligible roles", async () => {
  const calls = [];
  const host = { call: async method => {
    calls.push(method);
    return { subagents: [...roster, { ...expert("off", "Inactive"), enabled: false },
      { ...expert("scoped", "Other project"), scope: { mode: "projects", projects: ["/other"] } }] };
  } };
  const result = await proposeGoal({ host, project: "/demo", resolveProvider: async () => ({}),
    completeTurn: async (_provider, context, thinking, options) => {
      assert.equal(thinking, "off");
      assert.equal(context.tools, undefined);
      assert.ok(options.signal && options.maxOutputTokens <= 2000);
      const data = JSON.stringify(context.messages);
      assert.match(data, /Compare three providers/);
      assert.match(data, /Copywriter/);
      assert.doesNotMatch(data, /Other project|Inactive|Private profile text|\/demo/);
      return { text: JSON.stringify(plan) };
    } }, goal);
  assert.deepEqual(result.plan, plan);
  assert.deepEqual(result.eligibleIds, ["lead", "writer", "research"]);
  assert.deepEqual(calls, ["agents.list"]);
});

test("reject malformed proposals, self-review, repeated work and unusable assignments before dispatch", () => {
  for (const bad of [null, {}, [], { ...plan, approved: true }, { ...plan, leaderId: "off" }, { ...plan, tasks: [] },
    ...[{ assignee: "lead" }, { assignee: "missing" }, { title: "Write Python code" }, { dependsOn: ["t2"] },
      { status: "done" }, { kind: "review" }, { id: "final_review" }, { outputs: ["../x"] }, { title: "Draft comparison" }]
      .map(change => ({ ...plan, tasks: [{ ...task, ...change }, plan.tasks[1]] }))]) {
    assert.throws(() => validateGoal(bad, roster, goal), invalid);
  }
  for (const text of ["", "a".repeat(MAX_GROUP_GOAL_LENGTH + 1), "@writer only", "Do not delegate this task", "Export the final MP4"]) {
    assert.throws(() => validateGoal(plan, roster, text), invalid);
  }
  assert.throws(() => goalCoordination(plan, { ...config, mutedIds: ["writer"] }, roster, goal), invalid);
  assert.throws(() => goalCoordination(plan, config, roster.slice(0, 2), goal), invalid);
  assert.throws(() => goalCoordination(plan, config, roster.map(e => ({ ...e, enabled: e.id !== "lead" })), goal), invalid);
});

test("a local terminal review covers all work, even when one expert owns multiple steps", () => {
  const edited = { ...plan, tasks: plan.tasks.map(t => ({ ...t, assignee: "writer" })) };
  const memberIds = goalMemberIds(edited);
  assert.deepEqual(memberIds, ["lead", "writer"]);
  const c = goalCoordination(edited, { ...config, memberIds }, roster.slice(0, 2), goal);
  const tasks = c.board.snapshot();
  assert.equal(tasks.length, 3);
  assert.deepEqual(tasks.at(-1).dependsOn, ["t1", "t2"]);
  assert.equal(tasks.at(-1).assigneeId, "lead");
  assert.equal(tasks.at(-1).kind, "review");
  assert.ok(tasks.every(t => t.status === "pending"));
});

test("the pre-session planner uses only the selected account, never the first unrelated route", async () => {
  const { resolveGoalProvider } = await import("../electron/main/runtime/one-shot-provider.ts");
  const provider = { id: "custom", name: "Demo", enabled: true, models: [{ id: "chat" }], authKind: "none" };
  const deps = { providers: [{ ...provider, id: "other" }, provider],
    host: { call: async () => assert.fail("no secret read") }, catalog: { modelConfigFor: () => ({ input: ["text"] }) }, vendorOAuth: {} };
  const defaults = { defaultProviderId: "custom", defaultModelId: "chat" };
  const bound = await resolveGoalProvider({ ...deps, defaults });
  assert.deepEqual([bound.id, bound.modelId], ["custom", "chat"]);
  for (const overrides of [{ defaults: {} }, { defaults: { ...defaults, defaultModelId: "unknown" } },
    { providers: [{ ...provider, enabled: false }] }, { providers: [{ ...provider, extensionAgentKey: "fixture" }] }]) {
    await assert.rejects(resolveGoalProvider({ ...deps, defaults, ...overrides }), { errorCode: "MODEL_NOT_CONFIGURED" });
  }
});

test("reject unusable outputs, invalid JSON and explicit restrictions; do not run a fallback", async () => {
  const worker = { ...roster[2], permissionPreset: "edit", tools: ["Read", "Write"] };
  const filePlan = { leaderId: "lead", tasks: [{ ...task, outputs: ["prices.csv"] }] };
  assert.throws(() => validateGoal(filePlan, roster, goal), invalid);
  assert.deepEqual(validateGoal(filePlan, [roster[0], worker], "Export CSV"), filePlan);
  let calls = 0;
  const deps = { host: { call: async () => ({ subagents: [roster[0], worker] }) }, resolveProvider: async () => ({}),
    completeTurn: async () => { calls++; return { text: "not JSON" }; } };
  await assert.rejects(proposeGoal(deps, "Do not delegate"), invalid);
  assert.equal(calls, 0);
  await assert.rejects(proposeGoal(deps, goal), invalid);
  assert.equal(calls, 1);
  await assert.rejects(proposeGoal({ ...deps, completeTurn: async () => ({ text: JSON.stringify(filePlan) }) }, goal), invalid);
  await assert.rejects(proposeGoal({ ...deps, host: { call: async () => ({ subagents: [worker] }) } }, goal), { errorCode: "NOT_FOUND" });
});
