import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createFauxCore, fauxAssistantMessage, normalizeContext } from "@earendil-works/pi-ai";
import { AgentSidecar, HostProcess } from "@pi-desktop/host-runtime";
import { completeOneShot, genericModelConfig } from "@pi-desktop/agent-runtime";
import { EMPLOYEE_STARTER_PRESETS as presets, toolsForEmployeePermissionPreset } from "@pi-desktop/shared";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { starterEmployeeInput } = await import("../common/starter-employee-input.ts");
const { GroupOrchestrator, groupAffinitySessionId } = await import("../electron/main/services/group-orchestrator.ts");
const binaryPath = fileURLToPath(new URL("../../../target/debug/pi-desktop-host-core" + (process.platform === "win32" ? ".exe" : ""), import.meta.url));
const options = { skip: existsSync(binaryPath) ? false : "Requires a local debug build of host-core", timeout: 45000 };
const text = value => fauxAssistantMessage([{ type: "text", text: value }]);
const tool = (id, name, args) => ({ type: "toolCall", id, name, arguments: args });
const tools = (...calls) => fauxAssistantMessage(calls, { stopReason: "toolUse" });
const baseUrl = "https://example.invalid/v1";
const provider = { id: "fixture", name: "Fixture", modelId: "fixture", apiStyle: "responses", baseUrl, authKind: "none",
  supportsReasoning: false, supportedThinkingLevels: ["off"], modelConfig: genericModelConfig("fixture", baseUrl) };

async function fixture(t, responses, permissionMode = "auto", roles = ["Software Engineer", "System Architect"], temporary = false) {
  const dataDir = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "group-tools-"));
  const projectPath = join(dataDir, "test workspace");
  await mkdir(projectPath);
  const host = new HostProcess({ binaryPath, dataDir, onStderr() {},
    env: { HOME: dataDir, USERPROFILE: dataDir, PI_DESKTOP_AGENTS_DIR: join(dataDir, ".agents") } });
  const sidecar = new AgentSidecar({ launch: { command: process.execPath, args: [] }, onStderr() {} });
  t.after(async () => { await sidecar.dispose(); await host.dispose(); await rm(dataDir, { recursive: true, force: true }); });
  await host.handshake();
  assert.deepEqual((await host.call("agents.list")).subagents, []);
  sidecar.setHost(host);
  const roster = roles.map((role, index) => ({ ...presets[index], role }));
  for (const p of roster) {
    const subagent = { ...starterEmployeeInput(p, "zh-CN"), permissionPreset: "auto", tools: toolsForEmployeePermissionPreset("auto") };
    await host.call("agents.create", { subagent });
  }
  if (!temporary) await host.call("projects.create", { path: projectPath });
  const groupConfig = { memberIds: roster.map(p => p.id), leaderId: roster[0].id, mode: "handoff", maxTurns: 4, contextBudget: 12000 };
  const { session } = await host.call("session.create", { mode: "agent", sessionKind: "group", projectPath: temporary ? undefined : projectPath, groupConfig });
  const sessionId = session.id;
  await host.call("session.configure", { id: sessionId, mode: "agent", permissionMode });
  const commandShell = (await host.call("commandShells.list")).effective;
  const events = [], seen = [], executed = [];
  const faux = createFauxCore({ api: "openai-responses", provider: "fixture" });
  faux.setResponses(responses);
  const stream = (model, context, opts) => {
    seen.push(structuredClone(context));
    opts?.onProviderStreamEvent?.({ type: "response.reasoning_summary_text.delta", output_index: 0, summary_index: 0,
      delta: `Public progress ${seen.length}.` }, model);
    return faux.streamSimple(model, normalizeContext(context), opts);
  };
  const orchestrator = new GroupOrchestrator({ dataDir, getHost: () => host, memoryBaseDir: dataDir,
    emitAgentEvent: event => events.push(event), emitGroupState() {}, retryDelaysMs: [0],
    resolveEmployeeLaunch: async () => ({ provider, providerId: provider.id, modelId: provider.modelId, thinkingLevel: "off", commandShell }),
    completeTurn: (p, context, thinking, opts) => completeOneShot(p, context, thinking, { ...opts, stream }),
    employeeStream: stream,
    executeTool: async (params, signal) => { executed.push(params); return sidecar.executeGroupTool(params, signal); },
  });
  const send = async (content = "@苏禾 你来统筹调度，完成并验证成果") => {
    await orchestrator.sendAndWait({ sessionId, text: content });
    return (await host.call("session.get", { id: sessionId })).session.messages;
  };
  return { host, sidecar, dataDir, projectPath, sessionId, send, events, seen, executed, orchestrator, faux };
}

const PROTOCOL_TOOLS = new Set(["GroupHandoff", "GroupAskUser", "GroupTaskPlan"]);
const hostTools = context => context.tools.map(t => t.name).filter(name => !PROTOCOL_TOOLS.has(name));
const assertReadOnly = context => {
  assert.deepEqual(hostTools(context).sort(), ["Glob", "Grep", "Read"]);
  assert.match(context.systemPrompt, /read-only stage/i);
  assert.doesNotMatch(context.systemPrompt, /complete your assigned part now/i);
};

test("Host rechecks a legacy unsupported wait in place after Continue without replaying tools", options, async t => {
  const f = await fixture(t, [text("Opening brief."), tools(write("once", "measured.txt")), text("Measurements recorded."),
    text("Decision logged."), text(`Internal timing conflict for the director.\n@${presets[1].id} 接棒`)],
    "auto", ["Director", "Software Engineer", "Pixel Artist", "Music Designer"]);
  const { host, sessionId } = f;
  const ledger = async () => (await host.call("groupRuns.get", { sessionId })).run;
  const { session } = await host.call("session.get", { id: sessionId });
  await host.call("session.updateGroupConfig", { sessionId, groupConfig: { ...session.groupConfig, maxTurns: 12, continuousHandoff: false } });
  await host.call("session.appendMessage", { sessionId, message: { id: "goal", role: "user", status: "complete",
    createdAt: new Date().toISOString(), content: "Verify the animation timing and measured.txt." } });
  await host.call("session.appendMessage", { sessionId, message: { id: "prior", role: "assistant", status: "complete",
    createdAt: new Date().toISOString(), content: "Earlier check.", senderEmployeeId: presets[1].id,
    routeMeta: { kind: "handoff", round: 8, maxRounds: 8, returnReview: true, brief: false } } });
  const audits = [];
  const run = decide => new GroupOrchestrator({ ...f.orchestrator.deps,
    resolveDecisionPin: async () => ({ providerId: "starai-managed-test", modelId: "deepseek-v4.1-flash" }),
    resolveEmployeeLaunch: async ({ overridePin }) => ({ provider, ...overridePin, thinkingLevel: "off" }),
    completeTurn: async (_p, ctx, _effort, opts) => {
      assert.ok(opts.maxOutputTokens && !ctx.tools?.length);
      audits.push(ctx.messages[0].content);
      return { text: JSON.stringify(decide()) };
    },
  });
  const order = [1, 0, 2];
  await run(() => order.length ? { action: "continue", next: presets[order.shift()].id } : { action: "done" })
    .sendAndWait({ sessionId, text: "继续" });
  assert.equal(audits.length, 4);
  assert.ok(audits.every(input => input.includes('"goal":"Verify the animation timing and measured.txt."') && !input.includes('"action":"wait"')));
  assert.match(audits[0], /"prior":\[\{"from":"[^"]+","round":8,/);
  const original = await ledger();
  const history = async () => (await host.call("session.get", { id: sessionId })).session.messages;
  const messages = await history();
  assert.deepEqual(messages.slice(3).map(m => m.senderEmployeeId), [0, 1, 0, 2].map(n => presets[n].id));
  assert.deepEqual(f.executed.map(e => e.args.path), ["measured.txt"]);
  const owner = presets[2].id;
  const waiting = { ...original, status: "waiting", seq: original.seq + 1, resume: null,
    state: { ...original.state, seq: original.seq + 1, notice: "awaitingUser", awaitingSpeakerIds: [owner] },
    waiting: { owner, lastId: messages.at(-1).id, configKey: original.configKey } };
  assert.equal((await host.call("groupRuns.upsert", waiting)).ok, true);
  audits.length = 0;
  const restart = run(() => ({ action: "wait" }));
  const [offer] = await restart.hydrateFromHost();
  assert.equal(offer?.notice, "reviewPending");
  assert.equal(offer.resumable, true);
  assert.deepEqual(offer.awaitingSpeakerIds ?? [], []);
  assert.equal((await ledger()).status, "waiting");
  assert.equal(audits.length, 0);
  await restart.continue({ sessionId });
  await t.waitFor(() => assert.ok(!restart.isRunning(sessionId)));
  assert.equal(audits.length, 2);
  assert.ok(audits.every(input => !input.includes('"action":"wait"')));
  assert.match(audits[0], /Verify the animation timing/);
  assert.match(audits[0], /Internal timing conflict/);
  assert.match(audits[0], /"round":4/);
  const paused = await ledger();
  assert.equal(paused.status, "paused");
  assert.equal(paused.resume.pendingCueReview, messages.at(-1).id);
  assert.deepEqual(paused.toolState, original.toolState);
  const next = run(() => ({ action: "done" }));
  await next.hydrateFromHost();
  await next.continue({ sessionId });
  await t.waitFor(() => assert.ok(!next.isRunning(sessionId)));
  assert.equal((await ledger()).status, "completed");
  assert.deepEqual((await history()).map(m => m.id), messages.map(m => m.id));
  assert.equal(f.seen.length, 5);
  assert.deepEqual(f.executed.map(e => e.args.path), ["measured.txt"]);
});

test("Host reopens a completed cue for review only and never repeats the engineer's write", options, async t => {
  const f = await fixture(t, [tools(write("once", "verified.txt")), text("Data import verified. Artwork still needed.")]);
  const { host, sessionId } = f;
  await host.call("session.appendMessage", { sessionId, message: { id: "initial", role: "user", status: "complete",
    createdAt: new Date().toISOString(), content: "Produce and verify the assets." } });
  const original = await f.send("@苏禾");
  assert.equal(original.at(-1).status, "complete");
  assert.equal(f.orchestrator.runStates()[0].notice, "reviewPending");
  const requests = [];
  const pin = { providerId: "starai-managed-test", modelId: "deepseek-v4.1-flash" };
  const fresh = new GroupOrchestrator({ dataDir: f.projectPath, getHost: () => host, emitAgentEvent() {}, emitGroupState() {},
    resolveDecisionPin: async () => pin,
    resolveEmployeeLaunch: async ({ overridePin }) => ({ provider, ...overridePin, thinkingLevel: "off" }),
    completeTurn: async (_p, ctx, _effort, opts) => {
      requests.push({ ctx, max: opts.maxOutputTokens });
      return { text: opts.maxOutputTokens ? JSON.stringify(requests.length === 1
        ? { action: "recover", next: presets[1].id } : { action: "done" }) : "Art checked." };
    },
  });
  await fresh.sendAndWait({ sessionId, text: "继续接力" });
  const { session } = await host.call("session.get", { id: sessionId });
  assert.deepEqual(session.messages.slice(0, original.length).map(m => m.id), original.map(m => m.id));
  assert.deepEqual(session.messages.slice(original.length).map(m => m.senderEmployeeId ?? m.role), ["user", presets[1].id]);
  assert.deepEqual(requests.map(r => Boolean(r.max)), [true, false, true]);
  assert.match(requests[2].ctx.messages[0].content, /Art checked/);
  assert.match(JSON.stringify(requests[0].ctx.messages), /Artwork still needed/);
  assert.deepEqual(f.executed.map(e => e.args.path), ["verified.txt"]);
  assert.equal(await readFile(join(f.projectPath, "verified.txt"), "utf8"), "fixture");
});

test("accepted per-member summaries survive Host reload but stay out of peer context", options, async t => {
  const f = await fixture(t, [tools(tool("read", "Read", { path: "source.txt" })), text("Brief"), text("Complete"), text("Verified")]);
  await writeFile(join(f.projectPath, "source.txt"), "fixture");
  const messages = await f.send("Start the project");
  assert.equal(messages[1].content, "Brief");
  assert.equal(messages[1].thinking, "Public progress 1.\n\nPublic progress 2.");
  assert.equal(messages[2].thinking, "Public progress 3.");
  assert.doesNotMatch(JSON.stringify(f.seen), /Public progress/);
  assert.equal(f.executed.length, 1);
});

test("ordinary handoff restricts the opening stage, not a person or a resumed worker", options, async t => {
  const f = await fixture(t, [
    tools(write("w", "wrong.txt"), tool("cmd", "Bash", { command: "echo wrong" }), image("img")),
    text("Brief"), text("@用户 Which format?"), tools(write("ok", "worker.txt")), text("done"),
    text("revised brief"), tools(write("direct", "direct.txt")), text("delivered"),
  ]);
  const first = await f.send("Start the project");
  assertReadOnly(f.seen[0]);
  assert.equal(f.executed.length, 0);
  assert.equal(first[2].senderEmployeeId, presets[1].id);
  await f.send("Plain text");
  assert.deepEqual(f.executed.map(e => e.args.path), ["worker.txt"]);
  await f.orchestrator.regenerate({ sessionId: f.sessionId, messageId: first[1].id });
  await t.waitFor(() => assert.ok(!f.orchestrator.isRunning(f.sessionId)));
  assertReadOnly(f.seen.at(-1));
  await f.send(`@${presets[0].displayName} write direct.txt`);
  assert.deepEqual(f.executed.map(e => e.args.path), ["worker.txt", "direct.txt"]);
});

test("coordinator reads, peer writes, edits and runs a command, coordinator verifies read-only", options, async t => {
  const f = await fixture(t, [tools(tool("a", "Read", { path: "seed.txt" })), text("Please finish the draft."),
    tools(tool("b", "Write", { path: "draft.txt", content: "draft" })),
    tools(tool("a", "Edit", { path: "draft.txt", old_string: "draft", new_string: "ready" })),
    tools(tool("run", "Bash", { command: "cat draft.txt > result.txt" })), text("Check result.txt"),
    tools(tool("c", "Read", { path: "result.txt" })), text("verified")]);
  await writeFile(join(f.projectPath, "seed.txt"), "private-fixture-input");
  const history = await f.send();
  assert.deepEqual(f.executed.map(e => e.toolName), ["Read", "Write", "Edit", "Bash", "Read"]);
  assert.equal(await readFile(join(f.projectPath, "result.txt"), "utf8"), "ready");
  assert.equal(new Set(f.executed.map(e => e.toolCallId)).size, 5);
  assert.ok(f.executed.every(e => e.sessionId === f.sessionId && !e.permissionScope && e.turnId.startsWith("group-run:")));
  assert.notEqual(groupAffinitySessionId(f.sessionId, presets[0].id), f.sessionId);
  assert.deepEqual(history.slice(1).map(m => m.senderEmployeeId), [presets[0].id, presets[1].id, presets[0].id]);
  assert.equal(history.at(-1).content, "verified");
  assert.match(JSON.stringify(f.seen[1].messages.at(-1)), /private-fixture-input/);
  assert.match(JSON.stringify(f.seen[3].messages), /draft.txt/);
  assert.match(JSON.stringify(f.seen.at(-1).messages.at(-1)), /ready/);
  assert.doesNotMatch(JSON.stringify([history, f.events, ...f.seen.slice(3)]), /private-fixture-input/);
  assertReadOnly(f.seen[0]);
  assertReadOnly(f.seen.at(-1));
  assert.ok(f.seen[2].tools.some(tool => tool.name === "Bash"));
});

test("a targeted director cannot run commands and a writer can only save documents", options, async t => {
  const f = await fixture(t, [tools(write("a", "wrong.py"), tool("b", "Bash", { command: "echo wrong" })), text("brief"),
    tools(write("c", "wrong.py"), write("d", "scene.md")), text("scene")], "auto", ["短剧导演", "Screenwriter"]);
  await f.send("@苏禾 给出创作方向");
  assertReadOnly(f.seen[0]);
  assert.equal(f.executed.length, 0);
  await f.send("@陆鸣 写一场对白");
  assert.deepEqual(f.executed.map(call => call.args.path), ["scene.md"]);
  assert.equal(existsSync(join(f.projectPath, "wrong.py")), false);
});

test("an explicit cross-job request explains the boundary without a model or a silent redirect", options, async t => {
  const f = await fixture(t, [], "auto", ["软件工程师", "导演"]);
  const story = await f.send("@苏禾 写一集短剧剧本");
  assert.match(story.at(-1).content, /交给编剧/);
  assert.equal(story.at(-1).senderEmployeeId, presets[0].id);
  const code = await f.send("@陆鸣 写一段 Python 代码");
  assert.match(code.at(-1).content, /交给工程师/);
  assert.equal(code.at(-1).senderEmployeeId, presets[1].id);
  assert.equal(f.seen.length, 0);
  assert.equal(f.executed.length, 0);
});

const write = (id, path) => tool(id, "Write", { path, content: "fixture" });
const image = id => tool(id, "GenerateImages", { items: [{ prompt: "fixture" }] });
const video = id => tool(id, "GenerateVideo", { prompt: "fixture" });
const ask = f => new Promise(resolve => {
  const off = f.host.onNotification((method, params) => {
    if (method === "permissions.request") { off(); resolve(params); }
  });
});
const pending = f => f.host.call("permissions.pending", { sessionId: f.sessionId }).then(r => r.requests);

test("a goal runs the first worker with project tools and keeps its independent reviewer read-only", options, async t => {
  const f = await fixture(t, [tools(write("draft", "costs.csv")), text("Costs saved."),
    tools(tool("verify", "Read", { path: "costs.csv" })), text("Checked the comparison.\nREVIEW: approved")]);
  const { host, sessionId, orchestrator } = f;
  const { session } = await host.call("session.get", { id: sessionId });
  await host.call("session.updateGroupConfig", { sessionId, groupConfig: { ...session.groupConfig, continuousHandoff: false } });
  const goalPlan = { leaderId: presets[0].id, tasks: [
    { id: "costs", title: "Compare costs", assignee: presets[1].id, dependsOn: [], outputs: ["costs.csv"] },
  ] };
  await orchestrator.sendAndWait({ sessionId, text: "Export a CSV comparing costs", goalPlan });
  const messages = (await host.call("session.get", { id: sessionId })).session.messages;
  assert.deepEqual(f.executed.map(e => e.toolName), ["Write", "Read"]);
  assert.equal(await readFile(join(f.projectPath, "costs.csv"), "utf8"), "fixture");
  assertReadOnly(f.seen.at(-1));
  assert.equal(messages.at(-1).content, "Checked the comparison.");
  assert.equal(messages.at(-1).routeMeta.returnReview, true);
  const { run } = await host.call("groupRuns.get", { sessionId });
  assert.equal(run.status, "completed");
  assert.equal(run.state.tasks.at(-1).reviewOutcome, "approved");
});

test("temporary HTML and SVG goals write and verify in the team's scratch while an unrelated project is active", options, async t => {
  for (const [goal, path, content] of [
    ["创建一个html， 用svg画一个 鹦鹉骑自行车", "index.html", '<!doctype html><title>Parrot</title><svg xmlns="http://www.w3.org/2000/svg"><circle r="8"/></svg>'],
    ["Create an SVG file", "images/parrot.svg", '<svg xmlns="http://www.w3.org/2000/svg"><circle r="9"/></svg>'],
  ]) {
    const f = await fixture(t, [tools(tool("make", "Write", { path, content })), text("Saved."),
      tools(tool("inspect", "Read", { path })), text("Checked.\nREVIEW: approved")], "auto", ["Director", "Software Engineer"], true);
    const { host, sessionId, orchestrator, projectPath } = f;
    await host.call("workspace.set", { path: projectPath });
    const { session } = await host.call("session.get", { id: sessionId });
    assert.ok(!session.projectPath);
    await host.call("session.updateGroupConfig", { sessionId, groupConfig: { ...session.groupConfig, continuousHandoff: false } });
    const goalPlan = { leaderId: presets[0].id, tasks: [
      { id: "page", title: "Create the drawing", assignee: presets[1].id, dependsOn: [], outputs: [path] },
    ] };
    await orchestrator.sendAndWait({ sessionId, text: goal, goalPlan });
    const scratch = (await host.call("session.getScratchPath", { sessionId })).path;
    assert.equal(await readFile(join(scratch, path), "utf8"), content);
    assert.equal(existsSync(join(projectPath, path)), false);
    assert.equal((await host.call("workspace.get")).workspace.path, projectPath);
    assert.ok(!(await host.call("session.get", { id: sessionId })).session.projectPath);
    assert.deepEqual(f.executed.map(e => e.toolName), ["Write", "Read"]);
    assertReadOnly(f.seen.at(-1));
    assert.ok(f.seen[2].systemPrompt.includes(path), "review must name the actual required file");
    await t.waitFor(async () => {
      const { run } = await host.call("groupRuns.get", { sessionId });
      assert.equal(run.status, "completed");
      assert.deepEqual(run.state.tasks.map(task => task.status), ["done", "done"]);
      assert.equal(run.state.tasks.at(-1).reviewOutcome, "approved");
    });
  }
});

test("a temporary goal lets its artist edit a selected image once using a verified snapshot", options, async t => {
  const { referenceComposerFiles } = await import("../electron/main/composer-file-references.ts");
  const { createImageGenerationTool } = await import("../electron/main/services/image-generation-service.ts");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9mQAAAAASUVORK5CYII=", "base64");
  const ref = "attachments/" + createHash("sha256").update(png).digest("hex");
  const edit = tool("edit", "GenerateImages", { items: [{ prompt: "A bird in flight", images: [ref], resolution: "4K" }] });
  const f = await fixture(t, [tools(edit), text("Edited the image."), text("Verified.\nREVIEW: approved")],
    "auto", ["Director", "Animator"], true);
  const { host, sessionId, dataDir } = f;
  const path = join(f.projectPath, "input.png");
  await writeFile(path, png);
  const attachments = await referenceComposerFiles(dataDir, sessionId, null, [path]);
  const { session } = await host.call("session.get", { id: sessionId });
  assert.ok(!session.projectPath);
  await host.call("session.updateGroupConfig", { sessionId, groupConfig: { ...session.groupConfig, continuousHandoff: false } });
  const submitted = [];
  f.sidecar.setLocalTool("GenerateImages", createImageGenerationTool({
    dataDir, getHost: () => host, getStarAi: () => ({
      isSignedIn: async () => true,
      studioMedia: {
        submit: async form => {
          submitted.push({ resolution: form.get("resolution"), bytes: Buffer.from(await form.get("image[]").arrayBuffer()) });
          return Response.json({ success: true, data: { id: "fixture", status: "completed", result_urls: ["/image"] } });
        },
        download: async () => new Response(png),
      },
    }),
  }));
  const goalPlan = { leaderId: presets[0].id, tasks: [
    { id: "art", title: "Edit the bird illustration", assignee: presets[1].id, dependsOn: [], outputs: [] },
  ] };
  await f.orchestrator.sendAndWait({ sessionId, text: "Use the reference to draw a bird in 4K", attachments, goalPlan });
  assert.ok(hostTools(f.seen[0]).includes("GenerateImages"));
  assert.ok(JSON.stringify(f.seen[0].messages).includes(ref), "the artist needs the session snapshot for the edit");
  assert.ok(!JSON.stringify(f.seen).includes(path), "do not send the source's absolute path");
  assert.deepEqual(submitted, [{ resolution: "4K", bytes: png }]);
  assertReadOnly(f.seen.at(-1));
  assert.ok(!JSON.stringify(f.seen.at(-1).messages).includes(ref));
  const messages = (await host.call("session.get", { id: sessionId })).session.messages;
  assert.equal(messages[0].attachments[0].ref, ref);
  assert.equal(messages.at(-1).routeMeta.returnReview, true);
});

test("a direct request for visual confirmation pauses before any design handoff", options, async t => {
  const f = await fixture(t, [text("请确认视觉"), text("Unexpected design work")], "auto", ["产品总监", "体验设计师"]);
  const messages = await f.send("按方向 A 做一个页面");
  assert.deepEqual(messages.slice(1).map(m => m.senderEmployeeId), [presets[0].id]);
  const { run } = await f.host.call("groupRuns.get", { sessionId: f.sessionId });
  assert.equal(run.state.notice, "awaitingUser");
  assert.deepEqual(run.state.awaitingSpeakerIds, [presets[0].id]);
  assert.equal(f.executed.length, 0);
});

test("a confirmed design handoff skips the designer and writes once under the named engineer", options, async t => {
  const target = presets[2];
  const f = await fixture(t, [text("按方向 A 进行视觉设计。"),
    text(`交接对象：@${target.displayName}\n视觉方向已确认完毕，是否现在请 @${target.displayName} 开始实现代码？`),
    tools(write("ok", "page.html")), text("已完成")], "auto", ["产品总监", "体验设计师", "全栈工程师", "文案"]);
  const before = await f.send("按方向 A 做一个页面");
  assert.equal(before.length, 3);
  assert.equal(f.executed.length, 0);
  const after = await f.send("开始吧");
  assert.deepEqual(after.slice(before.length + 1).map(m => m.senderEmployeeId), [target.id]);
  assert.equal(await readFile(join(f.projectPath, "page.html"), "utf8"), "fixture");
  assert.deepEqual(f.events.filter(e => e.event.type === "tool_start").map(e => e.agentName), [target.displayName]);
});

test("an off-job source write ends the design turn, never leaks its payload and selects a fresh specialist", options, async t => {
  const f = await fixture(t, [text("方向 A"),
    tools(tool("wrong", "Write", { path: "wrong.html", content: "private rejected payload" }), write("later", "later.txt")),
    tools(write("right", "right.html")), text("已完成")], "auto", ["产品总监", "体验设计师", "文案", "软件工程师"]);
  const history = await f.send("请按设计方案制作页面");
  assert.deepEqual(history.slice(1).map(m => m.senderEmployeeId), [presets[0].id, presets[1].id, presets[3].id]);
  assert.deepEqual(f.executed.map(e => e.args.path), ["right.html"]);
  assert.equal(await readFile(join(f.projectPath, "right.html"), "utf8"), "fixture");
  assert.ok(history[2].content.includes(presets[3].displayName));
  assert.doesNotMatch(JSON.stringify([history, f.events, f.seen]), /Outside this job|private rejected payload|wrong\.html/);
});

test("a scope miss with no specialist stops with a short boundary instead of calling unrelated peers", options, async t => {
  const f = await fixture(t, [text("方向 A"), tools(write("wrong", "wrong.html")), text("unexpected")],
    "auto", ["产品总监", "体验设计师", "文案"]);
  const history = await f.send("请按方案制作页面");
  assert.equal(history.length, 3);
  assert.match(history.at(-1).content, /工程师/);
  assert.equal(f.executed.length, 0);
  assert.equal(f.seen.length, 2);
});

test("Host denials block writes and local media; interrupting an outstanding approval clears the real request", options, async t => {
  const f = await fixture(t, [tools(write("a", "blocked.txt")), text("denied"), tools(image("img")), text("no media"),
    tools(write("b", "cancelled.txt")), text("replacement")], "ask", ["Pixel Artist", "Developer"]);
  let started = 0;
  f.sidecar.setLocalTool("GenerateImages", async () => { started++; return { ok: true, content: {} }; });
  for (const name of ["Write", "GenerateImages"]) {
    const request = ask(f);
    const job = f.send(`@苏禾 ${name}`);
    const approval = await request;
    assert.equal(approval.sessionId, f.sessionId);
    assert.equal(approval.toolName, name);
    const start = f.events.find(e => e.event.type === "tool_start" && e.event.toolCallId === approval.toolCallId);
    assert.equal(start.agentName, "苏禾");
    await f.host.call("permissions.resolve", { requestId: approval.requestId, decision: "deny" });
    await job;
    assert.equal(f.seen.at(-1).messages.at(-1).isError, true);
  }
  assert.equal(started, 0);
  assert.equal(existsSync(join(f.projectPath, "blocked.txt")), false);
  const request = ask(f);
  const old = f.send("@苏禾 write");
  await request;
  assert.equal((await pending(f)).length, 1);
  const next = f.send("@苏禾 stop and reply only");
  const [, history] = await Promise.all([old, next]);
  assert.equal(history.at(-1).content, "replacement");
  assert.deepEqual(await pending(f), []);
  assert.equal(existsSync(join(f.projectPath, "cancelled.txt")), false);
  for (const { toolCallId } of f.executed) {
    assert.equal(f.events.filter(e => e.event.type === "tool_end" && e.event.toolCallId === toolCallId).length, 1);
  }
});

test("group media uses registered handlers once per kind across employees; free discovery and partial results stay distinct", options, async t => {
  const draw = tool("img", "GenerateImages", { items: [{ prompt: "fixture", resolution: "4K", aspectRatio: "16:9" }] });
  const f = await fixture(t, [text("brief"), tools(tool("list", "GenerateVideo", { listModels: true })), tools(draw), text("handoff"),
    tools(image("dup"), video("video")), tools(video("dup2")), text("review"), text("done")], "auto", ["Director", "Animator", "Animator"]);
  const calls = [];
  f.sidecar.setLocalTool("GenerateImages", async input => {
    assert.equal(input.args.items[0].resolution, "4K");
    assert.equal(input.args.items[0].aspectRatio, "16:9");
    calls.push([input.sessionId, "images"]);
    return { ok: true, content: { kind: "generated-images", results: [
      { status: "succeeded", path: "frame.png" }, { status: "failed", error: "private-provider-error", path: "missing.png" }] } };
  });
  f.sidecar.setLocalTool("GenerateVideo", async input => {
    calls.push([input.sessionId, input.args.listModels ? "list" : "video"]);
    return input.args.listModels ? { ok: true, content: { models: ["fixture-model"] } }
      : { ok: true, content: { kind: "generated-video", result: { status: "succeeded", path: "movie.mp4", token: "private-token" } } };
  });
  const history = await f.send("@苏禾 你来统筹调度，生成一张 16:9 的 4K 图片和一段视频");
  assert.deepEqual(calls, ["list", "images", "video"].map(name => [f.sessionId, name]));
  assert.match(JSON.stringify(f.seen[2].messages.at(-1)), /fixture-model/);
  assert.match(JSON.stringify(f.seen[4].messages), /frame.png/);
  assert.match(JSON.stringify(f.seen.at(-1).messages), /movie.mp4/);
  assert.doesNotMatch(JSON.stringify([history, f.seen, f.events]), /private-provider-error|missing.png|private-token/);
});

test("native group audio separates discovery from one approved generation and hands off only saved paths", options, async t => {
  const audio = (id, args) => tool(id, "GenerateAudio", args);
  const request = { prompt: "piano", model: "starai-music", confirm: true };
  const f = await fixture(t, [text("brief"), tools(audio("list", { listModels: true })), tools(audio("no", { prompt: "piano" })),
    tools(audio("yes", request)), text("handoff"), tools(audio("dup", request)), text("review"), text("done")], "auto", ["Director", "Sound Designer", "Composer"]);
  const calls = [];
  f.sidecar.setLocalTool("GenerateAudio", async ({ args }) => {
    calls.push(args);
    return args.listModels ? { ok: true, content: { models: [{ model: "starai-music" }] } }
      : { ok: true, content: { kind: "generated-audio", files: [{ path: "song.mp3", url: "private-url" }] } };
  });
  const history = await f.send("@苏禾 你来统筹调度，已确认费用，生成一首歌");
  assert.deepEqual(calls, [{ listModels: true }, request]);
  assert.match(JSON.stringify(f.seen.at(-1).messages), /song.mp3/);
  assert.doesNotMatch(JSON.stringify([history, f.seen, f.events]), /private-url/);
});

test("stopAll aborts a local handler and the rest of its batch, and drops stale media", options, async t => {
  const f = await fixture(t, [tools(image("img"), write("b", "late.txt"))], "auto", ["Illustrator", "Engineer"]);
  const started = Promise.withResolvers();
  let cancelled = false;
  f.sidecar.setLocalTool("GenerateImages", async ({ signal }) => {
    started.resolve();
    await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
    cancelled = true;
    return { ok: true, content: { results: [{ status: "succeeded", path: "obsolete.png" }] } };
  });
  const job = f.send("@苏禾 生成图片");
  await started.promise;
  f.orchestrator.stopAll();
  const history = await job;
  assert.equal(cancelled, true);
  assert.equal(f.executed.length, 1);
  assert.doesNotMatch(JSON.stringify([history, f.events]), /obsolete.png/);
  assert.equal(f.events.filter(e => e.event.type === "tool_end").length, 1);
});

test("stop cancels a running foreground command and prevents later writes", options, async t => {
  if (process.platform === "win32") return t.skip("POSIX command fixture");
  const f = await fixture(t, [tools(tool("long", "Bash", { command: "echo started > running; sleep 30; echo late > late" }), write("b", "late.txt"))]);
  const job = f.send("@苏禾 run");
  await t.waitFor(() => assert.ok(existsSync(join(f.projectPath, "running"))), { timeout: 12000 });
  const stop = Date.now();
  assert.equal(f.orchestrator.stop(f.sessionId), true);
  await job;
  assert.ok(Date.now() - stop < 10000);
  assert.equal(f.executed.length, 1);
  assert.equal(existsSync(join(f.projectPath, "late")), false);
  assert.equal(existsSync(join(f.projectPath, "late.txt")), false);
});

test("isolated MP3 to MP4 handoff: probe audio, mux a real file, verify both streams", options, async t => {
  if (process.platform === "win32") return t.skip("POSIX command fixture");
  let ffmpeg, ffprobe;
  try {
    [ffmpeg, ffprobe] = ["ffmpeg", "ffprobe"].map(name => execFileSync("which", [name], { encoding: "utf8" }).trim());
  } catch { return t.skip("Requires ffmpeg and ffprobe"); }
  const probe = `"${ffprobe}" -v error -show_entries stream=codec_type -of csv=p=0`;
  const f = await fixture(t, [text("brief"), tools(tool("source", "Bash", { command: `${probe} 'test song.mp3'` })),
    tools(tool("mux", "Bash", { command: `"${ffmpeg}" -v error -nostdin -f lavfi -i color=blue:s=128x72:r=12 -i 'test song.mp3' -shortest -c:v mpeg4 -c:a aac 'test song.mp4'` })),
    tools(tool("verify", "Bash", { command: `${probe} 'test song.mp4'` })), text("streams verified"), text("reviewed")]);
  execFileSync(ffmpeg, ["-v", "error", "-nostdin", "-f", "lavfi", "-i", "sine=duration=0.5", join(f.projectPath, "test song.mp3")]);
  await f.send("@苏禾 你来统筹调度，处理 test song.mp3 并在同目录生成 MP4");
  assert.equal(f.executed.length, 3);
  assert.match(JSON.stringify(f.seen[2].messages.at(-1)), /audio/);
  assert.match(JSON.stringify(f.seen[4].messages.at(-1)), /video.*audio/);
  const actual = execFileSync(ffprobe, ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", join(f.projectPath, "test song.mp4")], { encoding: "utf8" });
  assert.deepEqual(actual.trim().split(/\s+/).sort(), ["audio", "video"]);
});

test("a cut tool call resumes from the last real write without partial execution", options, async t => {
  const f = await fixture(t, [tools(write("once", "once.txt")),
    fauxAssistantMessage([write("cut", "partial.txt")], { stopReason: "length" }), text("Verified once.txt")]);
  const history = await f.send("@苏禾 write once");
  assert.equal(history.at(-1).status, "complete");
  assert.deepEqual(f.executed.map(e => e.args.path), ["once.txt"]);
  assert.equal(await readFile(join(f.projectPath, "once.txt"), "utf8"), "fixture");
  assert.equal(existsSync(join(f.projectPath, "partial.txt")), false);
  assert.equal(f.seen.at(-1).systemPrompt, f.seen[0].systemPrompt);
  assert.ok(f.seen.at(-1).messages.some(m => m.role === "toolResult"));
  assert.equal(f.seen.at(-1).messages.at(-1).role, "user");
});

test("stop during group preparation prevents dispatch; a failed final response does not replay a write", options, async t => {
  const f = await fixture(t, [tools(write("once", "once.txt")), text(""), text(""), tools(write("again", "twice.txt")), text("unexpected")]);
  const cancelled = f.send("@苏禾 first");
  assert.equal(f.orchestrator.stop(f.sessionId), true);
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal(f.seen.length, 0);
  const history = await f.send("@苏禾 next");
  assert.deepEqual(f.executed.map(e => e.args.path), ["once.txt"]);
  assert.equal(await readFile(join(f.projectPath, "once.txt"), "utf8"), "fixture");
  assert.equal(f.seen.length, 3);
  assert.equal(history.at(-1).status, "error");
});

test("Host replaces a failed cue in place before a fresh peer, without automatic replay of a dispatched write", options, async t => {
  const f = await fixture(t, [tools(write("once", "once.txt")), text(""), text(""), text("Artifact verified.\n@陆鸣 接棒"), text("Reviewed.")]);
  const original = await f.send("@苏禾");
  assert.equal(original.length, 2);
  assert.equal(original[1].status, "error");
  assert.equal(f.seen.length, 3);
  await f.orchestrator.regenerate({ sessionId: f.sessionId, messageId: original[1].id });
  await t.waitFor(() => assert.ok(!f.orchestrator.isRunning(f.sessionId)));
  const { session } = await f.host.call("session.get", { id: f.sessionId });
  assert.deepEqual(session.messages.slice(0, 2).map(m => m.id), original.map(m => m.id));
  assert.deepEqual(session.messages.slice(1).map(m => [m.senderEmployeeId, m.routeMeta.round, m.status]),
    [[presets[0].id, 1, "complete"], [presets[1].id, 2, "complete"]]);
  assert.equal(f.seen.length, 5);
  assert.match(JSON.stringify(f.seen.at(-1).messages), /Artifact verified/);
  assert.deepEqual(f.executed.map(e => e.args.path), ["once.txt"]);
  assert.equal(await readFile(join(f.projectPath, "once.txt"), "utf8"), "fixture");
});

test("allow-once applies to the requested file alone, and a custom tool subset cannot acquire media or writes", options, async t => {
  const f = await fixture(t, [tools(write("ok", "approved.txt")), text("written"), tools(write("blocked", "extra.txt"), image("img")), text("restricted")], "ask");
  const request = ask(f);
  const job = f.send("@苏禾 write");
  const { requestId } = await request;
  await f.host.call("permissions.resolve", { requestId, decision: "allow-once" });
  await job;
  assert.equal(await readFile(join(f.projectPath, "approved.txt"), "utf8"), "fixture");
  await f.host.call("agents.update", { id: presets[0].id, subagent: { tools: ["Read", "Bash"], permissionPreset: "auto" } });
  await f.send("@苏禾 next");
  assert.deepEqual(hostTools(f.seen.at(-1)), ["Read", "Bash"]);
  assert.equal(f.executed.length, 1);
  assert.deepEqual(await pending(f), []);
});

test("group queue isolates sessions, skips cancelled waiters and recovers after a failed operation", async () => {
  const { GroupToolQueue } = await import("../electron/main/services/group-tools.ts");
  const queue = new GroupToolQueue();
  const signal = new AbortController().signal;
  const waiter = new AbortController();
  const hold = Promise.withResolvers();
  const order = [];
  const first = queue.submit("a", signal, async () => { order.push(1); await hold.promise; throw Error("failed"); });
  const second = queue.submit("a", waiter.signal, async () => order.push(2));
  const last = queue.submit("a", signal, async () => order.push(3));
  await queue.submit("b", signal, async () => order.push(4));
  assert.deepEqual(order, [1, 4]);
  waiter.abort();
  hold.resolve();
  await Promise.all([assert.rejects(first, /failed/), assert.rejects(second, { name: "AbortError" }), last]);
  assert.deepEqual(order, [1, 4, 3]);
});

test("group queue retains the active writer after its last queued successor is cancelled", async () => {
  const { GroupToolQueue } = await import("../electron/main/services/group-tools.ts");
  const queue = new GroupToolQueue();
  const signal = new AbortController().signal;
  const started = Promise.withResolvers();
  const hold = Promise.withResolvers();
  const order = [];
  const first = queue.submit("s", signal, async () => {
    started.resolve();
    await hold.promise;
    order.push("write finished");
  });
  await started.promise;
  const waiter = new AbortController();
  const cancelled = queue.submit("s", waiter.signal, async () => order.push("cancelled"));
  waiter.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  const read = queue.submitRead("s", signal, async () => order.push("read"));
  const write = queue.submit("s", signal, async () => order.push("next write"));
  await new Promise(resolve => setImmediate(resolve));
  hold.resolve();
  await Promise.all([first, read, write]);
  assert.deepEqual(order, ["write finished", "read", "next write"]);
});

test("group queue runs concurrent submitRead calls in parallel while serializing exclusive writes", async () => {
  const { GroupToolQueue } = await import("../electron/main/services/group-tools.ts");
  const queue = new GroupToolQueue();
  const signal = new AbortController().signal;
  const gate = Promise.withResolvers();
  let activeReaders = 0;
  let maxConcurrentReaders = 0;
  const events = [];

  const reader = (name) =>
    queue.submitRead("s1", signal, async () => {
      activeReaders += 1;
      maxConcurrentReaders = Math.max(maxConcurrentReaders, activeReaders);
      events.push(`start:${name}`);
      await gate.promise;
      activeReaders -= 1;
      events.push(`end:${name}`);
      return name;
    });

  const r1 = reader("r1");
  const r2 = reader("r2");
  const r3 = reader("r3");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(maxConcurrentReaders, 3, "read-only group tools should execute concurrently");

  let writerStarted = false;
  const w1 = queue.submit("s1", signal, async () => {
    writerStarted = true;
    events.push("write");
    return "w1";
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(writerStarted, false, "exclusive write must wait for active concurrent readers");

  gate.resolve();
  const settled = await Promise.all([r1, r2, r3, w1]);
  assert.deepEqual(settled, ["r1", "r2", "r3", "w1"]);
  assert.equal(events.at(-1), "write");
});

test("concurrent speakers cannot overwrite a peer, repeat commands, or leak provider/credential data", async () => {
  const { GroupToolRun, GroupToolQueue } = await import("../electron/main/services/group-tools.ts");
  const run = new GroupToolRun(new GroupToolQueue());
  const executions = [], events = [], seen = [];
  const employee = (id, path) => {
    const faux = createFauxCore({ api: "openai-responses", provider: "fixture" });
    faux.setResponses([tools(write("a", path), tool("b", "Bash", { command: "echo fixture" }),
      tool("c", "Read", { path }), tool("d", "BrowserPreview", { path })), text("result password=hidden-credential")]);
    const input = {
      stage: "work", profile: { id, displayName: id, role: "Developer", permissionPreset: "auto", tools: toolsForEmployeePermissionPreset("auto") },
      session: { id: "group", mode: "agent" }, signal: new AbortController().signal, round: 1, turnId: "group-run:test",
      launch: { provider, commandShell: { id: "bash", dialect: "bash" }, thinkingLevel: "off" },
      deps: {
        emitAgentEvent(event) { events.push(event); },
        employeeStream(model, context, opts) { seen.push(context); return faux.streamSimple(model, normalizeContext(context), opts); },
        async executeTool(params) {
          executions.push(params.toolName);
          if (params.toolName === "BrowserPreview") throw Error("hidden-provider-detail");
          return { ok: true, content: { content: '"apiKey": "hidden-credential"', token: "hidden-credential" } };
        },
      },
    };
    assert.equal(run.forEmployee({ ...input, session: { ...input.session, mode: "plan" } }), undefined);
    assert.equal(run.forEmployee({ ...input, launch: { provider: { modelConfig: { toolCall: false } } } }), undefined);
    const worker = run.forEmployee(input);
    return worker.complete({ tools: worker.tools, messages: [{ role: "user", content: "work", timestamp: 1 }] }, id, 12000);
  };
  const results = await Promise.all([employee("lead", "./draft"), employee("peer", "draft")]);
  assert.equal(run.canRepair(1, "lead"), false);
  assert.equal(run.canRepair(1, "peer"), false);
  assert.equal(run.canRepair(2, "lead"), true);
  assert.equal(executions.filter(n => n === "Write").length, 1);
  assert.equal(executions.filter(n => n === "Bash").length, 1);
  assert.equal(executions.filter(n => n === "Read").length, 2);
  assert.equal(executions.filter(n => n === "BrowserPreview").length, 2);
  assert.doesNotMatch(JSON.stringify([results, events, seen]), /hidden-credential|hidden-provider-detail/);
});

test("Host persists a final protocol handoff review and resumes its result without repeating the write", options, async t => {
  const f = await fixture(t, [text("Brief"), tools(write("once", "measured.txt")),
    tools(tool("return", "GroupHandoff", { targetId: presets[0].id })), text("Decision needed on new evidence."),
    tools(write("again", "measured.txt")), text("Decision recorded.")]);
  const { sessionId, host } = f;
  const reviews = [];
  const pin = { providerId: "starai-managed-test", modelId: "deepseek-v4.1-flash" };
  const makeRun = ready => new GroupOrchestrator({ ...f.orchestrator.deps,
    resolveDecisionPin: async () => pin,
    resolveEmployeeLaunch: async ({ overridePin }) => ({ provider, ...overridePin, thinkingLevel: "off" }),
    completeTurn: async (_p, ctx) => {
      reviews.push(ctx.messages[0].content);
      if (reviews.length === 1) return { text: JSON.stringify({ action: "continue", next: presets[1].id }) };
      if (!ready) throw new Error("unavailable");
      return { text: JSON.stringify(reviews.length === 3 ? { action: "continue", next: presets[0].id } : { action: "done" }) };
    },
  });
  await makeRun(false).sendAndWait({ sessionId, text: "Review the measurements together." });
  const ledger = async () => (await host.call("groupRuns.get", { sessionId })).run;
  // The in-memory run can finish before the Host acknowledges its final upsert.
  await t.waitFor(async () => assert.equal((await ledger())?.status, "paused"));
  const paused = await ledger();
  assert.equal(paused.state.notice, "reviewPending");
  assert.ok(reviews[1].includes(`"suggested":"${presets[0].id}"`));
  const next = makeRun(true);
  assert.equal((await next.hydrateFromHost())[0].resumable, true);
  await next.continue({ sessionId });
  await t.waitFor(() => assert.ok(!next.isRunning(sessionId)));
  assert.ok(reviews[2].includes(`"suggested":"${presets[0].id}"`));
  assertReadOnly(f.seen.at(-1));
  assert.deepEqual(f.executed.map(e => e.args.path), ["measured.txt"]);
  const messages = (await host.call("session.get", { id: sessionId })).session.messages;
  assert.deepEqual(messages.map(m => m.senderEmployeeId ?? m.role), ["user", presets[0].id, presets[1].id, presets[0].id]);
  assert.equal(messages.at(-1).routeMeta.returnReview, true);
  await t.waitFor(async () => assert.equal((await ledger())?.status, "completed"));
});

async function continuousFixture(t, responses) {
  const f = await fixture(t, responses);
  const { host, sessionId } = f;
  const { session } = await host.call("session.get", { id: sessionId });
  await host.call("session.updateGroupConfig", { sessionId, groupConfig: { ...session.groupConfig, maxTurns: 1, continuousHandoff: true } });
  const ledger = async () => (await host.call("groupRuns.get", { sessionId })).run;
  const makeRun = (completeTurn, useTools = true) => new GroupOrchestrator({ ...f.orchestrator.deps,
    resolveDecisionPin: async () => ({ providerId: "starai-managed-test", modelId: "deepseek-v4.1-flash" }),
    resolveEmployeeLaunch: async ({ overridePin }) => ({ provider, ...overridePin, thinkingLevel: "off" }),
    ...(!useTools ? { executeTool: undefined } : {}), completeTurn,
  });
  return { ...f, makeRun, ledger };
}

test("continuous handoff restores a paged Host history and rechecks the tail before round 65", options, async t => {
  const { host, sessionId, makeRun, ledger } = await continuousFixture(t, []);
  let delivered = 0, resumed = false;
  const checks = [];
  const complete = async (_p, ctx, _thinking, opts) => {
    if (!opts.maxOutputTokens) return { text: `Record ${++delivered}` };
    checks.push(ctx.messages[0].content);
    if (delivered === 64 && !resumed) throw Error("offline");
    return { text: JSON.stringify(delivered >= 65 ? { action: "done" } : { action: "continue", next: presets[delivered % 2].id }) };
  };
  await makeRun(complete, false).sendAndWait({ sessionId, text: "Compare all observations to goal-X." });
  // The loop can finish before the final Host ledger write has settled.
  await t.waitFor(async () => assert.equal((await ledger())?.status, "paused"));
  const paused = await ledger();
  assert.equal(paused.status, "paused");
  assert.equal(paused.resume.round, 65);
  assert.equal(paused.state.continuousHandoff, true);
  assert.equal(paused.state.maxTurns, undefined);
  const recent = (await host.call("session.get", { id: sessionId, messageLimit: 60 })).session;
  assert.ok(recent.hasMoreBefore && !recent.messages.some(m => m.id === paused.requestId));
  assert.equal(recent.messages.at(-1).id, paused.resume.pendingCueReview);
  const next = makeRun(complete, false);
  assert.equal((await next.hydrateFromHost())[0].resumable, true);
  assert.equal(delivered, 64);
  resumed = true;
  await next.continue({ sessionId });
  await t.waitFor(() => assert.ok(!next.isRunning(sessionId)));
  assert.equal(delivered, 65);
  assert.match(checks.at(-2), /goal-X/);
  assert.match(checks.at(-2), /Record 64/);
  assert.doesNotMatch(checks.join(""), /Infinity|"remainingTurns":null/);
  const last = (await host.call("session.get", { id: sessionId, messageLimit: 1 })).session.messages.at(-1);
  assert.equal(last.routeMeta.round, 65);
  assert.equal(last.routeMeta.maxRounds, undefined);
  assert.equal(last.routeMeta.returnReview, true);
  await t.waitFor(async () => assert.equal((await ledger())?.status, "completed"));
});

test("continuous handoff allows a fresh scoped Edit only after Read, without replay across Host recovery", options, async t => {
  const path = "notes.txt";
  const edit = (id, file = path) => tool(id, "Edit", { path: file, old_string: "fixture", new_string: "fixture corrected" });
  const f = await continuousFixture(t, [text("Brief"), tools(write("first", path)), text("Delivered notes.txt"), text("Fix a typo in notes.txt"),
    tools(edit("unread"), write("denied", "other.txt"), tool("cmd", "Bash", { command: "echo no" }), image("media")),
    tools(tool("inspect", "Read", { path })), tools(edit("wrong", "other.txt"), edit("correct")), text("Corrected notes.txt"),
    text("Review updates to notes.txt"), tools(tool("read-again", "Read", { path })), tools(edit("replay")), text("Verified unchanged."),
    text("Regenerated review.")]);
  const { host, sessionId, projectPath, ledger, makeRun } = f;
  let decisions = 0;
  const decide = async () => {
    decisions++;
    if (decisions === 4) throw Error("offline");
    const next = presets[[2, 5].includes(decisions) ? 0 : 1].id;
    const revision = [3, 6].includes(decisions) ? { path, change: "Correct the fixture spelling" } : undefined;
    return { text: JSON.stringify(decisions >= 7 ? { action: "done" } : { action: "continue", next, revision }) };
  };
  await makeRun(decide).sendAndWait({ sessionId, text: "Produce and correct notes.txt using peer feedback." });
  const paused = await ledger();
  assert.equal(paused.status, "paused");
  assert.equal(paused.resume.round, 5);
  assert.equal(await readFile(join(projectPath, path), "utf8"), "fixture corrected");
  assert.equal(existsSync(join(projectPath, "other.txt")), false);
  assert.deepEqual(hostTools(f.seen[4]).sort(), ["Edit", "Glob", "Grep", "Read"]);
  assert.deepEqual(f.executed.map(x => x.toolName), ["Write", "Read", "Edit"]);
  const resumed = makeRun(decide);
  await resumed.hydrateFromHost();
  await resumed.continue({ sessionId });
  await t.waitFor(() => assert.ok(!resumed.isRunning(sessionId)));
  const messages = (await host.call("session.get", { id: sessionId })).session.messages;
  assert.equal(messages[4].routeMeta.returnRevision, true);
  assert.equal(messages[6].routeMeta.returnRevision, true);
  assert.equal((await ledger()).status, "completed");
  assert.deepEqual(f.executed.map(x => x.toolName), ["Write", "Read", "Edit", "Read"]);
  await resumed.regenerate({ sessionId, messageId: messages[4].id });
  await t.waitFor(() => assert.ok(!resumed.isRunning(sessionId)));
  assertReadOnly(f.seen.at(-1));
  assert.equal(await readFile(join(projectPath, path), "utf8"), "fixture corrected");
});

test("Host restores a board review without granting writes or replaying its upstream task", options, async t => {
  const f = await continuousFixture(t, [text("Opening brief"), tools(write("draft", "draft.txt")), text("Draft ready"),
    tools(write("forbidden", "forbidden.txt")), text("Correct the heading.\nREVIEW: changes_requested"),
    tools(write("final", "final.txt")), text("Final delivered"), text("Final checked")]);
  const { sessionId, host, makeRun, ledger, projectPath } = f;
  const tasks = [
    { id: "draft", title: "Draft", assignee: presets[1].id, outputs: ["draft.txt"] },
    { id: "gate", title: "Inspect the draft", kind: "review", assignee: presets[0].id, dependsOn: ["draft"] },
    { id: "final", title: "Correct the heading", assignee: presets[1].id, dependsOn: ["gate"], outputs: ["final.txt"] },
  ];
  let decisions = 0;
  const decide = async () => {
    decisions++;
    if (decisions === 3) throw Error("offline");
    return { text: JSON.stringify(decisions === 1 ? { action: "plan", tasks } : { action: decisions === 6 ? "done" : "continue" }) };
  };
  await makeRun(decide).sendAndWait({ sessionId, text: "Draft, review and correct the report." });
  const paused = await ledger();
  assert.equal(paused.status, "paused");
  assert.equal(paused.state.reviewIssue, "unavailable");
  assert.equal(paused.resume.tasks[1].reviewOutcome, "changes_requested");
  assertReadOnly(f.seen[3]);
  assert.equal(existsSync(join(projectPath, "forbidden.txt")), false);
  const next = makeRun(decide);
  await next.hydrateFromHost();
  await next.continue({ sessionId });
  await t.waitFor(() => assert.ok(!next.isRunning(sessionId)));
  assert.equal((await ledger()).status, "completed");
  assert.deepEqual(f.executed.map(e => e.args.path), ["draft.txt", "final.txt"]);
  const messages = (await host.call("session.get", { id: sessionId })).session.messages;
  assert.equal(messages[3].routeMeta.returnReview, true);
  assert.equal(messages[5].routeMeta.kind, "summary");
});

test("Host accepts only newly verified foreground outputs as group receipts", options, async t => {
  const file = "new-report.txt";
  const command = `node -e "require('fs').writeFileSync('${file}', 'report')"`;
  const f = await fixture(t, [tools(tool("report", "Bash", { command, outputFiles: [file, "missing.txt", "../outside.txt"] })), text("Report delivered.")]);
  await f.send("@苏禾 create the report");
  assert.equal(await readFile(join(f.projectPath, file), "utf8"), "report");
  assert.equal(f.executed.length, 1);
  assert.equal(f.executed[0].args.outputFiles, undefined);
  const result = f.events.map(e => e.event).find(e => e.type === "tool_end");
  assert.deepEqual(result.result.paths, [join(f.projectPath, file)]);
});
