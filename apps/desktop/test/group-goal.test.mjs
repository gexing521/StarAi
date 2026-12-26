import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { goalMemberIds, MAX_GROUP_GOAL_LENGTH } from "@pi-desktop/shared";
import { goalCoordination, proposeGoal, validateGoal } from "../electron/main/services/group-goal.ts";
import { deliveryRequirement, needsArtifact } from "../electron/main/services/group-delivery-check.ts";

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

test("correct invalid JSON once but never loosen validation or retry explicit restrictions", async () => {
  const worker = { ...roster[2], permissionPreset: "edit", tools: ["Read", "Write"] };
  const filePlan = { leaderId: "lead", tasks: [{ ...task, outputs: ["prices.csv"] }] };
  assert.throws(() => validateGoal(filePlan, roster, goal), invalid);
  assert.deepEqual(validateGoal(filePlan, [roster[0], worker], "Export CSV"), filePlan);
  let calls = 0;
  const deps = { host: { call: async () => ({ subagents: [roster[0], worker] }) }, resolveProvider: async () => ({}),
    completeTurn: async () => { calls++; return { text: "not JSON" }; } };
  await assert.rejects(proposeGoal(deps, "Do not delegate"), invalid);
  assert.equal(calls, 0);
  await assert.rejects(proposeGoal(deps, goal), { errorCode: "GROUP_GOAL_PLAN_INVALID" });
  assert.equal(calls, 2);
  assert.deepEqual((await proposeGoal({ ...deps, completeTurn: async () => ({ text: JSON.stringify(filePlan) }) }, "Export CSV")).plan, filePlan);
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
  assert.equal(payload.outputRoot, "session");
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
      if (text.startsWith("```")) await assert.rejects(request, { errorCode: "GROUP_GOAL_PLAN_INVALID" });
      else assert.deepEqual((await request).plan, plan);
    }
  }
});

test("temporary chats support discussion and scoped file plans without creating a workspace at preview time", async () => {
  const deps = { host: { call: async () => ({ subagents: roster }) }, resolveProvider: async () => ({}),
    completeTurn: async () => ({ text: JSON.stringify(plan) }) };
  assert.deepEqual((await proposeGoal(deps, goal)).plan, plan);
  assert.deepEqual((await proposeGoal(deps, "画个鸟")).plan, plan);
  const worker = { ...roster[2], permissionPreset: "edit", tools: ["Read", "Write"] };
  const csv = { leaderId: "lead", tasks: [{ ...task, outputs: ["prices.csv"] }] };
  const result = await proposeGoal({ ...deps, host: { call: async method => {
    assert.equal(method, "agents.list");
    return { subagents: [roster[0], worker] };
  } }, completeTurn: async () => ({ text: JSON.stringify(csv) }) }, "导出 CSV");
  assert.deepEqual(result.plan, csv);
});

const htmlGoal = "创建一个html， 用svg画一个 鹦鹉骑自行车";
const htmlPlan = { leaderId: "lead", tasks: [
  { id: "page", title: "制作内嵌 SVG 的 HTML 页面", assignee: "eng", dependsOn: [], outputs: ["index.html"] },
] };
const engineer = { ...expert("eng", "Full-stack Engineer"), tools: ["Read", "Write"], permissionPreset: "edit" };
const artist = { ...expert("art", "Illustrator"), tools: ["Read", "Write"], permissionPreset: "edit" };
const fileRoster = [roster[0], engineer, artist];
const fileDeps = {
  host: { call: async method => {
    assert.equal(method, "agents.list");
    return { subagents: fileRoster };
  } },
  resolveProvider: async () => ({ id: "selected", modelId: "model" }),
};

test("an HTML deliverable with inline SVG stays HTML and distinguishes code examples and input files", () => {
  for (const [text, type] of [
    [htmlGoal, "html"], ["创建一个 HTML，用 SVG 画一只骑车的鹦鹉", "html"],
    ["生成单页 HTML 动画，内嵌 SVG", "html"], ["用 SVG 画一只鹦鹉，输出 HTML 文件", "html"],
    ["Create a self-contained HTML file with inline SVG", "html"], ["Build an HTML animation", "html"],
    ["创建一份 SVG 文件", "svg"], ["Create an SVG of a parrot", "svg"],
    ["把 SVG 转成 HTML", "html"], ["导出 SVG", "svg"], ["导出 CSV", "csv"],
    ["Create a CSV from this HTML", "csv"], ["Create a PDF from an SVG", "pdf"],
    ["Convert an SVG to HTML", "html"], ["将 HTML 导出为 PDF", "pdf"],
    ["Create an HTML report from a CSV", "html"], ["导出 MP4，使用 SVG 素材", "mp4"],
    ["做一个内嵌 SVG 的 HTML 文件", "html"], ["生成一份 HTML 页面，插入 MP4 播放器", "html"],
  ]) {
    assert.equal(deliveryRequirement(text).type, type, text);
    assert.ok(needsArtifact(text), text);
  }
  for (const text of ["解释如何创建一个 HTML 页面", "只要 HTML 代码，不要创建文件", "分析这个 SVG",
    "Show me how to create an HTML file", "Review this HTML file", "画个鸟", "把图片放在 SVG 所在目录",
    "Explain how to export an SVG", "Create a summary from this HTML", "不要创建 HTML 文件，只解释做法"]) {
    assert.equal(needsArtifact(text), false, text);
  }
  assert.throws(() => validateGoal({ ...htmlPlan, tasks: [{ ...htmlPlan.tasks[0], outputs: [] }] }, fileRoster, htmlGoal), invalid);
  assert.throws(() => validateGoal({ ...htmlPlan, tasks: [{ ...htmlPlan.tasks[0], outputs: ["bird.svg"] }] }, fileRoster, htmlGoal), invalid);
  assert.throws(() => validateGoal({ ...htmlPlan, tasks: [{ ...htmlPlan.tasks[0], assignee: "art" }] }, fileRoster, htmlGoal), invalid);
  assert.throws(() => validateGoal(htmlPlan, [roster[0], { ...engineer, tools: ["Read", "Edit"] }], htmlGoal), invalid);
});

test("the temporary HTML planner corrects missing output or a wrong discipline once, without echoing invalid output", async () => {
  for (const broken of ["{}", "private-invalid-text", JSON.stringify({ ...htmlPlan, tasks: [
    { ...htmlPlan.tasks[0], assignee: "art" },
  ] }), JSON.stringify({ ...htmlPlan, tasks: [{ ...htmlPlan.tasks[0], outputs: [] }] })]) {
    const calls = [];
    const result = await proposeGoal({ ...fileDeps, completeTurn: async (provider, context, _thinking, opts) => {
      calls.push(opts.signal);
      assert.equal(provider.id, "selected");
      assert.equal(context.tools, undefined);
      assert.doesNotMatch(JSON.stringify(context), /private-invalid-text|Private profile text|\/Users\//);
      const input = JSON.parse(context.messages[0].content);
      assert.equal(input.goal, htmlGoal);
      assert.equal(input.outputRoot, "session");
      assert.equal(input.requiredFormat, "html");
      assert.equal(input.experts.find(m => m.id === "eng").code, true);
      assert.ok(!input.experts.find(m => m.id === "art").code);
      if (calls.length === 2) {
        assert.match(context.systemPrompt, /correct/i);
        const hint = context.systemPrompt.split("Correct the rejected plan. ").at(-1);
        const expected = broken.includes('"art"') ? /matching capability/
          : broken.includes('"outputs":[]') ? /matching the requested format/ : /exact JSON fields/;
        assert.match(hint, expected);
      }
      return { text: calls.length === 1 ? broken : JSON.stringify(htmlPlan) };
    } }, htmlGoal);
    assert.equal(calls.length, 2);
    assert.equal(calls[0], calls[1]);
    assert.deepEqual(result.plan, htmlPlan);
    assert.deepEqual(result.ownerIdsByTask, [["eng"]]);
  }
});

test("HTML planning does not retry authentication failures or cancellation and explains an absent writer", async () => {
  const fail = Object.assign(new Error("Denied"), { errorCode: "PROVIDER_UNAUTHORIZED" });
  let calls = 0;
  const deps = { ...fileDeps, completeTurn: async () => { calls++; throw fail; } };
  await assert.rejects(proposeGoal({ ...deps, host: { call: async () => ({ subagents: [roster[0], artist] }) } }, htmlGoal),
    { errorCode: "GROUP_GOAL_NEEDS_ENGINEER" });
  assert.equal(calls, 0);
  await assert.rejects(proposeGoal(deps, htmlGoal), fail);
  assert.equal(calls, 1);
  const controller = new AbortController();
  await assert.rejects(proposeGoal({ ...deps, signal: controller.signal, completeTurn: async () => {
    calls++; controller.abort(); return { text: "{}" };
  } }, htmlGoal), { name: "AbortError" });
  assert.equal(calls, 2);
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
