import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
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

test("an implicit model uses the selected group's granted chat model, not its first marketplace item", async () => {
  const { resolveGoalProvider } = await import("../electron/main/runtime/one-shot-provider.ts");
  const id = "starai-managed-test";
  const provider = { id, name: "Team", authKind: "none", models: [{ id: "gpt-image-2" }, { id: "chat" }, { id: "other" }],
    defaultModelId: "chat", starAiGroup: { chatModels: ["other", "chat"] } };
  const deps = { host: { call: async () => assert.fail("no secret read") }, catalog: { modelConfigFor: () => ({ input: ["text"] }) },
    vendorOAuth: {}, providers: [provider], defaults: { defaultProviderId: id } };
  assert.equal((await resolveGoalProvider(deps)).modelId, "chat");
  assert.equal((await resolveGoalProvider({ ...deps, providers: [{ ...provider, defaultModelId: undefined }] })).modelId, "other");
  for (const defaultModelId of ["gpt-image-2", "withdrawn"]) {
    await assert.rejects(resolveGoalProvider({ ...deps, defaults: { ...deps.defaults, defaultModelId } }), { errorCode: "MODEL_NOT_CONFIGURED" });
  }
  await assert.rejects(resolveGoalProvider({ ...deps, providers: [{ ...provider, starAiGroup: { chatModels: [] } }] }),
    { errorCode: "MODEL_NOT_CONFIGURED" });
});

test("a drawing goal in a temporary chat uses the published Astra effort ladder and one tool-free request", async t => {
  const { completeOneShot } = await import("@pi-desktop/agent-runtime");
  const { ModelsDevCatalog } = await import("../electron/main/models-dev-catalog.ts");
  const { resolveGoalProvider } = await import("../electron/main/runtime/one-shot-provider.ts");
  const { EMPLOYEE_STARTER_PRESETS } = await import("@pi-desktop/shared");
  const { starterEmployeeInput } = await import("../common/starter-employee-input.ts");
  const subagents = EMPLOYEE_STARTER_PRESETS.map(p => ({ ...starterEmployeeInput(p, "zh-CN"), enabled: true }));
  const drawing = { leaderId: "suhe-pm", tasks: [{ id: "art", title: "绘制小鸟", assignee: "moran-art", dependsOn: [], outputs: [] }] };
  const model = "gpt-6.3-astra";
  const catalog = new ModelsDevCatalog({ catalogPath: fileURLToPath(new URL("../resources/models.dev/api.json", import.meta.url)) });
  assert.equal(await catalog.ensureLoaded(), true);
  const provider = { id: "starai-managed-test", name: "StarAI", vendorKey: "custom", apiStyle: "chat_completions",
    baseUrl: "https://example.invalid/v1", authKind: "none", starAiGroup: { chatModels: [model] },
    models: [{ id: model, thinkingLevels: [], contextWindow: 256000, contextWindowSource: "user" }] };
  catalog.configureAccount(provider);
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = await new Request(url, init).json();
    requests.push(body);
    if (body.response_format || !["low", "medium", "high", "xhigh", "max"].includes(body.reasoning_effort)) {
      return Response.json({ error: { message: "Unsupported planning parameters" } }, { status: 400 });
    }
    const content = "```json\n" + JSON.stringify(drawing) + "\n```";
    const chunk = { id: "reply", model, choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  });
  const result = await proposeGoal({ host: { call: async () => ({ subagents }) },
    resolveProvider: () => resolveGoalProvider({ catalog, providers: [provider], host: {}, vendorOAuth: {},
      defaults: { defaultProviderId: provider.id, defaultModelId: model } }), completeTurn: completeOneShot }, "画个鸟");
  assert.deepEqual(result.plan, drawing);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, model);
  assert.equal(requests[0].reasoning_effort, "low");
  assert.equal(requests[0].response_format, undefined);
  assert.equal(requests[0].tools, undefined);
  const payload = JSON.parse(requests[0].messages.at(-1).content);
  assert.equal(payload.goal, "画个鸟");
  assert.equal(payload.workspace, false);
  assert.equal(payload.experts.find(e => e.id === "moran-art").images, true);
  assert.ok(!payload.experts.find(e => e.id === "suhe-pm").images);
  assert.doesNotMatch(JSON.stringify(requests), /private-folder/);
});

test("goal transport keeps JSON opt-in narrow and rejects ambiguous or invalid fenced replies", async () => {
  const deps = { host: { call: async () => ({ subagents: roster }) }, project: "/demo" };
  for (const [id, json] of [["starai-managed-test", true], ["custom", undefined]]) {
    const resolveProvider = async () => ({ id, modelId: "deepseek-v4.1-flash" });
    for (const text of [JSON.stringify(plan), '```json\n{}\n```\n```json\n' + JSON.stringify(plan) + '\n```',
      '```json\n' + JSON.stringify({ ...plan, status: "approved" }) + '\n```']) {
      const request = proposeGoal({ ...deps, resolveProvider, completeTurn: async (_p, _c, _t, options) => {
        assert.equal(options.jsonObject, json);
        return { text };
      } }, goal);
      if (text.startsWith("```")) await assert.rejects(request, invalid);
      else assert.deepEqual((await request).plan, plan);
    }
  }
});

test("temporary chats still accept discussion; file goals ask for a project before spending a request", async () => {
  const deps = { host: { call: async () => ({ subagents: roster }) }, resolveProvider: async () => ({}),
    completeTurn: async () => ({ text: JSON.stringify(plan) }) };
  assert.deepEqual((await proposeGoal(deps, goal)).plan, plan);
  assert.deepEqual((await proposeGoal(deps, "画个鸟")).plan, plan);
  await assert.rejects(proposeGoal({ ...deps, resolveProvider: async () => assert.fail("no provider needed") }, "导出 CSV"),
    { errorCode: "WORKSPACE_REQUIRED" });
});

test("the planning deadline is not mistaken for user cancellation", async t => {
  const timer = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => timer.signal);
  const deps = { host: { call: async () => ({ subagents: roster }) }, resolveProvider: async () => ({}),
    completeTurn: async () => {
      timer.abort(new DOMException("Timeout", "TimeoutError"));
      throw Object.assign(new Error("aborted"), { errorCode: "TURN_ABORTED" });
    } };
  await assert.rejects(proposeGoal(deps, goal), { errorCode: "TIMEOUT" });
});

test("a plan waits for directory publication without changing an existing account or model", async () => {
  const { loadGoalProvider } = await import("../electron/main/runtime/one-shot-provider.ts");
  const id = "starai-managed-team";
  const provider = { id, name: "Team", authKind: "none", models: [{ id: "chat" }], starAiGroup: { chatModels: ["chat"] } };
  const ready = Promise.withResolvers();
  const publishing = Promise.withResolvers();
  let providers = [];
  let defaults = {};
  const host = { call: async method => {
    if (method === "settings.get") return defaults;
    if (method === "providers.list") return { providers };
    assert.fail(method);
  } };
  const deps = { host, logger: { app() {} }, vendorOAuth: {},
    catalog: { ensureLoaded: async () => {}, configureAccount() {}, modelConfigFor: () => ({ input: ["text"] }) },
    getPendingStarAiSync: () => { ready.resolve(); return publishing.promise; } };
  const request = loadGoalProvider(deps);
  await Promise.race([ready.promise, request.then(() => assert.fail("started before publication"))]);
  providers = [{ ...provider, id: "starai-managed-other" }, provider];
  defaults = { defaultProviderId: id, defaultModelId: "chat" };
  publishing.resolve();
  assert.equal((await request).id, id);
  for (const pinned of [{ defaultProviderId: "starai-managed-removed" }, { defaultProviderId: id, defaultModelId: "removed" }]) {
    defaults = pinned;
    await assert.rejects(loadGoalProvider({ ...deps, getPendingStarAiSync: () => {
      defaults = { defaultProviderId: "starai-managed-other", defaultModelId: "chat" };
      return Promise.resolve();
    } }), { errorCode: "MODEL_NOT_CONFIGURED" });
  }
});
