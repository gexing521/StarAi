import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { GroupOrchestrator } from "../electron/main/services/group-orchestrator.ts";
import {
  GroupTaskBoard, parseTaskPlan, projectOutputCheck, renderTaskPlan, stripTaskPlan,
} from "../electron/main/services/group-task-board.ts";

const groupId = "sess-group-board";
const NAMES = ["陈默", "林澈", "陆鸣", "苏禾"];
const member = (displayName, i) => ({
  id: `member-${i}`, name: `member-${i}`, displayName, role: "专家", category: "general",
  avatarTone: "indigo", avatarGlyph: displayName[0], description: "", tools: ["Read"], permissionPreset: "readonly",
  knowledgeSources: [], memoryEnabled: false, enabled: true, scope: "all", path: `/tmp/member-${i}.md`,
  updatedAt: new Date().toISOString(),
});
const roster = NAMES.map(member);
const fence = (tasks) => `\`\`\`group-tasks\n${JSON.stringify(tasks)}\n\`\`\``;
const reply = (id, status = "complete") => ({ id: `r-${id}`, role: "assistant", content: "ok", status, senderEmployeeId: id });

function project(t) {
  const dir = mkdtempSync(join(process.env.PI_SCRATCH_DIR || tmpdir(), "group-board-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function harness({ projectPath, completeTurn, maxTurns, members = roster, scratchPath }) {
  const persisted = [];
  const events = [];
  const states = [];
  const session = {
    projectPath, id: groupId, title: "Board", mode: "agent", sessionKind: "group",
    groupConfig: { memberIds: roster.map((m) => m.id), leaderId: roster[0].id, mode: "discuss", maxRounds: 4, mutedIds: [],
      ...(maxTurns ? { maxTurns } : {}) },
    messages: persisted, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
  const host = {
    async call(method, params) {
      if (method === "search.group") return { hits: [] };
      if (method === "session.get") return { session: { ...session, messages: [...persisted] } };
      if (method === "session.getScratchPath") {
        assert.equal(params.sessionId, groupId);
        return { path: scratchPath?.() };
      }
      if (method === "session.appendMessage") {
        persisted.push(params.message);
        return { ok: true };
      }
      if (method === "agents.read") {
        const record = members.find((m) => m.id === params.id);
        return record ? { subagent: record, body: "" } : { subagent: null };
      }
      if (method === "employee.knowledgeIndex") return { entries: [] };
      if (method === "employee.knowledgeSearch") return { hits: [] };
      return {};
    },
  };
  const orchestrator = new GroupOrchestrator({
    dataDir: projectPath, getHost: () => host,
    emitAgentEvent: (env) => events.push(env), emitGroupState: (st) => states.push(st),
    resolveEmployeeLaunch: async () => ({
      provider: { id: "starai", name: "StarAI", modelId: "claude-sonnet-4-6", apiKey: "test" },
      providerId: "starai", modelId: "claude-sonnet-4-6", thinkingLevel: "off",
    }),
    completeTurn, retryDelaysMs: [],
  });
  return { orchestrator, persisted, events, states, session };
}

const speaker = (context) => NAMES.find((name) => context.systemPrompt.includes(`姓名：${name}`));
const taskOf = (context) => /You own task (t\d+)/u.exec(JSON.stringify(context))?.[1];
const replies = (persisted) => persisted.filter((m) => m.role === "assistant");

async function settled(orchestrator) {
  for (let i = 0; i < 1000 && orchestrator.isRunning(groupId); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(orchestrator.isRunning(groupId), false);
}

test("a coordinator plan is parsed strictly and rejected as a whole when anything is doubtful", () => {
  const plan = [
    { id: "t1", title: "API draft", assignee: "member-1", outputs: ["api.md"] },
    { id: "t2", title: "UI draft", assignee: "@陆鸣" },
    { id: "t3", title: "Notes", assignee: "{苏禾}", dependsOn: ["t1", "t2", "t1"], outputs: ["docs/notes.md"] },
  ];
  const tasks = parseTaskPlan(`brief\n${fence(plan)}`, roster);
  assert.deepEqual(tasks.map((t) => [t.id, t.assigneeId, t.dependsOn, t.outputs, t.status]), [
    ["t1", "member-1", [], ["api.md"], "pending"],
    ["t2", "member-2", [], [], "pending"],
    ["t3", "member-3", ["t1", "t2"], ["docs/notes.md"], "pending"],
  ]);
  assert.equal(parseTaskPlan(fence({ tasks: plan }), roster).length, 3);
  for (const bad of [
    [{ ...plan[0], dependsOn: ["t2"] }, { ...plan[1], dependsOn: ["t1"] }],
    [{ ...plan[0], assignee: "nobody" }],
    [{ ...plan[0], dependsOn: ["t9"] }],
    [{ ...plan[0], dependsOn: ["t1"] }],
    [plan[0], plan[0]],
    [{ ...plan[0], title: "  " }],
    Array.from({ length: 13 }, (_, i) => ({ ...plan[1], id: `x${i}` })),
  ]) assert.equal(parseTaskPlan(fence(bad), roster), null, JSON.stringify(bad));
  assert.equal(parseTaskPlan("```group-tasks\n[not json\n```", roster), null);
  assert.equal(parseTaskPlan("no plan here", roster), null);
  assert.equal(parseTaskPlan(fence(plan), [...roster, { ...roster[2], id: "dup" }])?.length, undefined);

  // A streaming or stored reply never shows the raw block.
  assert.equal(stripTaskPlan("brief\n```group-tasks\n[{\"id\":"), "brief");
  const shown = renderTaskPlan(`brief\n${fence(plan)}\nthanks`, tasks, roster);
  assert.doesNotMatch(shown, /group-tasks/);
  assert.match(shown, /\*\*t3\*\* Notes → @苏禾 ⟵ t1, t2 · `docs\/notes.md`/);
});

test("the board runs independent tasks together, waits for inputs and blocks what a failure feeds", async () => {
  const tasks = parseTaskPlan(fence([
    { id: "t1", title: "A", assignee: "member-1", outputs: ["a.md"] },
    { id: "t2", title: "B", assignee: "member-2" },
    { id: "t3", title: "C", assignee: "member-1", dependsOn: ["t1"] },
    { id: "t4", title: "D", assignee: "member-3", dependsOn: ["t2"] },
  ]), roster);
  const board = new GroupTaskBoard(tasks, roster[0], roster);
  const present = async () => "present";
  let round = board.plan(12);
  assert.deepEqual(round.speakers.map((m) => m.id), ["member-1", "member-2"]);
  assert.equal(round.parallel, true);
  assert.match(round.instructions["member-1"], /task t1.*a\.md/su);
  await board.settle([reply("member-1"), reply("member-2", "error")], [], present);
  assert.deepEqual(board.snapshot().map((t) => [t.id, t.status, t.note]),
    [["t1", "done", undefined], ["t2", "failed", "failed"], ["t3", "pending", undefined], ["t4", "blocked", "upstream"]]);
  assert.equal(board.involves("member-3"), false);
  round = board.plan(12);
  assert.deepEqual(round.speakers.map((m) => m.id), ["member-1"]);
  assert.match(round.instructions["member-1"], /inputs are done: t1/u);
  await board.settle([reply("member-1")], [], present);
  round = board.plan(12);
  assert.equal(round.routeKind, "summary");
  assert.match(round.instruction, /t2 \[failed: failed\][\s\S]*t4 \[blocked: upstream\]/u);
  assert.deepEqual(board.plan(12).speakers, []);

  // A missing declared output fails the task; a stopped reply leaves it to run again.
  const strict = new GroupTaskBoard(tasks.slice(0, 1), roster[0], roster);
  strict.plan(1);
  await strict.settle([reply("member-1", "aborted")], [], present);
  assert.equal(strict.snapshot()[0].status, "pending");
  strict.plan(1);
  await strict.settle([reply("member-1")], [], async () => "missing");
  assert.deepEqual(strict.snapshot()[0].missingOutputs, ["a.md"]);
});

test("declared outputs are checked inside the project only", async (t) => {
  const dir = project(t);
  writeFileSync(join(dir, "full.md"), "x");
  writeFileSync(join(dir, "empty.md"), "");
  mkdirSync(join(dir, "out"));
  const check = projectOutputCheck(dir);
  assert.equal(await check("full.md"), "present");
  assert.equal(await check(join(dir, "out")), "present");
  assert.equal(await check("empty.md"), "missing");
  assert.equal(await check("absent.md"), "missing");
  assert.equal(await check("../outside.md"), "unverified");
  assert.equal(await check("/etc/hosts"), "unverified");
  assert.equal(await projectOutputCheck(undefined)("full.md"), "unverified");
});

const PLAN = [
  { id: "t1", title: "API draft", assignee: "member-0", outputs: ["api.md"] },
  { id: "t2", title: "UI draft", assignee: "member-2", outputs: ["ui.md"] },
  { id: "t3", title: "Release notes", assignee: "member-3", dependsOn: ["t1", "t2"], outputs: ["notes.md"] },
];
const OUTPUT = { t1: "api.md", t2: "ui.md", t3: "notes.md" };

test("a coordinator's task board drives the crew: parallel work, dependency order, output checks and a review", async (t) => {
  const dir = project(t);
  const contexts = [];
  let active = 0;
  let peak = 0;
  const h = harness({ projectPath: dir, completeTurn: async (_p, context) => {
    contexts.push(context);
    const task = taskOf(context);
    if (!task) return { text: contexts.length === 1 ? `Goal: ship it.\n${fence(PLAN)}` : "Review: all three tasks are done." };
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 20));
    writeFileSync(join(dir, OUTPUT[task]), `${task} content`);
    active--;
    return { text: `${task} written` };
  } });
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: "@林澈 你来统筹调度，完成发布方案" });

  const rows = replies(h.persisted);
  assert.deepEqual(rows.map((m) => [m.senderEmployeeId, m.routeMeta.round]),
    [["member-1", 1], ["member-0", 2], ["member-2", 2], ["member-3", 3], ["member-1", 4]]);
  assert.equal(rows.at(-1).routeMeta.kind, "summary");
  assert.equal(peak, 2);
  // The dependent task saw both inputs' actual replies.
  const notes = contexts.find((c) => taskOf(c) === "t3");
  assert.match(JSON.stringify(notes.messages), /t1 written[\s\S]*t2 written|t2 written[\s\S]*t1 written/u);
  // Stored and streamed text show a readable list, never the raw plan.
  assert.doesNotMatch(rows[0].content, /group-tasks/);
  assert.match(rows[0].content, /\*\*t3\*\* Release notes → @苏禾/);
  assert.ok(h.events.every((e) => !JSON.stringify(e).includes("```group-tasks")));
  const final = h.states.at(-1);
  assert.deepEqual(final.tasks.map((task) => [task.id, task.status]), [["t1", "done"], ["t2", "done"], ["t3", "done"]]);
  assert.equal(final.maxRounds, 6);
  assert.equal(final.skippedSpeakerIds, undefined);
  assert.ok(!final.resumable);
  assert.match(JSON.stringify(contexts.at(-1)), /Task board:/);
});

test("a missing output fails its task, blocks dependents and is reported in the review", async (t) => {
  const dir = project(t);
  const asked = [];
  const contexts = [];
  const h = harness({ projectPath: dir, completeTurn: async (_p, context) => {
    contexts.push(context);
    asked.push(speaker(context));
    const task = taskOf(context);
    if (!task) return { text: asked.length === 1 ? `Plan:\n${fence(PLAN)}` : "Review done." };
    if (task !== "t2") writeFileSync(join(dir, OUTPUT[task]), "x");
    return { text: `${task} reported` };
  } });
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: "@林澈 你来统筹调度，完成发布方案" });
  // The notes owner never starts: its UI input is missing.
  assert.deepEqual(asked.sort(), ["林澈", "林澈", "陆鸣", "陈默"].sort());
  assert.ok(!existsSync(join(dir, "notes.md")));
  const final = h.states.at(-1);
  assert.deepEqual(final.tasks.map((task) => [task.id, task.status, task.note ?? null]),
    [["t1", "done", null], ["t2", "failed", "missingOutput"], ["t3", "blocked", "upstream"]]);
  assert.deepEqual(final.tasks[1].missingOutputs, ["ui.md"]);
  assert.match(JSON.stringify(contexts.at(-1)), /t2 \[failed: missingOutput\][^\n]*missing: ui\.md/u);
  // A member blocked upstream is not an unserved recipient.
  assert.equal(final.skippedSpeakerIds, undefined);
});

test("a stopped board continues with only its unfinished tasks", { timeout: 8000 }, async (t) => {
  const dir = project(t);
  const asked = [];
  let hang = true;
  const h = harness({ projectPath: dir, completeTurn: async (_p, context, _thinking, opts) => {
    const task = taskOf(context);
    asked.push(task ?? speaker(context));
    if (!task) return { text: asked.length === 1 ? `Plan:\n${fence(PLAN)}` : "Review done." };
    if (task === "t3" && hang) {
      return new Promise((_resolve, reject) => opts.signal.addEventListener("abort",
        () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    }
    writeFileSync(join(dir, OUTPUT[task]), "x");
    return { text: `${task} reported` };
  } });
  await h.orchestrator.send({ sessionId: groupId, text: "@林澈 你来统筹调度，完成发布方案" });
  for (let i = 0; i < 400 && !asked.includes("t3"); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(h.orchestrator.stop(groupId), true);
  await settled(h.orchestrator);
  let state = h.states.at(-1);
  assert.equal(state.resumable, true);
  assert.deepEqual(state.tasks.map((task) => task.status), ["done", "done", "pending"]);

  hang = false;
  asked.length = 0;
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.deepEqual(asked, ["t3", "林澈"]);
  state = h.states.at(-1);
  assert.deepEqual(state.tasks.map((task) => task.status), ["done", "done", "done"]);
  assert.ok(!state.resumable);
  assert.equal(h.persisted.filter((m) => m.role === "user").length, 1);
});

test("without a valid plan the coordinator keeps the fixed crew schedule", async (t) => {
  const dir = project(t);
  const asked = [];
  const cyclic = [{ ...PLAN[0], dependsOn: ["t3"] }, PLAN[1], PLAN[2]];
  const h = harness({ projectPath: dir, completeTurn: async (_p, context) => {
    asked.push(speaker(context));
    return { text: asked.length === 1 ? `Plan:\n${fence(cyclic)}` : "contribution" };
  } });
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: "@林澈 你来统筹调度，完成发布方案" });
  assert.equal(asked[0], "林澈");
  assert.equal(asked.at(-1), "林澈");
  assert.deepEqual(new Set(asked.slice(1, -1)), new Set(["陈默", "陆鸣", "苏禾"]));
  assert.equal(h.states.at(-1).tasks, undefined);
  // An invalid plan block is still hidden from the stored brief.
  assert.doesNotMatch(replies(h.persisted)[0].content, /group-tasks/);
});

test("a goal launches the approved board directly, then a read-only lead delivers the reviewed result", async t => {
  const seen = [];
  const h = harness({ projectPath: project(t), completeTurn: async (_provider, context) => {
    seen.push(context);
    return { text: JSON.stringify(context).includes("REVIEW: approved") ? "Verified delivery.\nREVIEW: approved" : "Research complete." };
  } });
  h.session.groupConfig = { memberIds: ["member-0", "member-1"], leaderId: "member-0", mode: "handoff", continuousHandoff: false };
  const goalPlan = { leaderId: "member-0", tasks: [{ id: "t1", title: "Compare pricing", assignee: "member-1", dependsOn: [], outputs: [] }] };
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: "Compare pricing", goalPlan });
  assert.deepEqual(replies(h.persisted).map(m => m.senderEmployeeId), ["member-1", "member-0"]);
  assert.equal(replies(h.persisted).at(-1).routeMeta.returnReview, true);
  assert.equal(replies(h.persisted).at(-1).content, "Verified delivery.");
  assert.match(JSON.stringify(seen[1]), /Research complete/);
  assert.equal(h.persisted[0].content, "Compare pricing");
  assert.ok(h.states.some(s => s.tasks?.[0].status === "running"));
  assert.equal(h.states.at(-1).tasks[1].reviewOutcome, "approved");
  await assert.rejects(h.orchestrator.send({ sessionId: groupId, text: "Repeat", goalPlan }), { errorCode: "INVALID_ARGUMENT" });
  assert.equal(h.persisted.length, 3);
});

const goalConfig = { memberIds: ["member-0", "member-1"], leaderId: "member-0", mode: "handoff", continuousHandoff: false };
const goalTask = { id: "t1", title: "Compare pricing", assignee: "member-1", dependsOn: [], outputs: [] };
const launch = (tasks = [goalTask]) => ({ sessionId: groupId, text: "Compare pricing", goalPlan: { leaderId: "member-0", tasks } });

const pageGoal = () => ({ ...launch([{ ...goalTask, title: "Create a page", outputs: ["index.html"] }]), text: "Create an HTML file" });
function temporaryGoal(dir, completeTurn, scratchPath = () => join(dir, "scratch", groupId)) {
  const members = [roster[0], { ...roster[1], role: "Software Engineer", permissionPreset: "edit", tools: ["Read", "Write"] }];
  const h = harness({ projectPath: dir, completeTurn, members, scratchPath });
  h.session.projectPath = undefined;
  h.session.groupConfig = goalConfig;
  return h;
}

test("a missing, mismatched or redirected scratch root stops before appending the goal", async t => {
  for (const failure of ["absent", "other", "store-link", "session-link", "not-folder"]) {
    const dir = project(t);
    const store = join(dir, "scratch");
    const scratch = join(store, groupId);
    const other = join(dir, "outside");
    mkdirSync(other);
    if (failure === "store-link") symlinkSync(other, store, "dir");
    if (failure === "session-link") { mkdirSync(store); symlinkSync(other, scratch, "dir"); }
    if (failure === "not-folder") writeFileSync(store, "busy");
    const h = temporaryGoal(dir, () => assert.fail("no model call"),
      () => failure === "absent" ? undefined : failure === "other" ? join(store, "other") : scratch);
    await assert.rejects(h.orchestrator.send(pageGoal()), { errorCode: "GROUP_GOAL_STORAGE_UNAVAILABLE" }, failure);
    assert.deepEqual(h.persisted, []);
    assert.equal(existsSync(join(other, groupId)), false);
    assert.equal(h.orchestrator.isRunning(groupId), false);
  }
});

test("an old, empty, redirected or lost goal file cannot pass review, even with an approval footer", async t => {
  for (const failure of ["old", "empty", "directory", "outside", "link", "redirect", "removed", "changed"]) {
    const dir = project(t);
    const scratch = join(dir, "scratch", groupId);
    const target = join(scratch, "index.html");
    mkdirSync(scratch, { recursive: true });
    if (failure === "old") writeFileSync(target, "old file");
    let reviews = 0;
    const h = temporaryGoal(dir, async (_provider, context) => {
      if (taskOf(context)) {
        if (failure === "empty") writeFileSync(target, "");
        if (failure === "directory") mkdirSync(target);
        if (failure === "outside" || failure === "link") {
          const source = join(failure === "outside" ? dir : scratch, "unrelated.html");
          writeFileSync(source, "unrelated");
          symlinkSync(source, target);
        }
        if (failure === "redirect") {
          renameSync(scratch, join(dir, "original"));
          symlinkSync(dir, scratch, "dir");
          writeFileSync(join(dir, "index.html"), "unrelated");
        }
        if (failure === "removed" || failure === "changed") writeFileSync(target, "new");
        return { text: "Claimed delivery" };
      }
      reviews++;
      if (failure === "removed") rmSync(target);
      if (failure === "changed") writeFileSync(target, "replaced during review");
      return { text: "Claimed verified.\nREVIEW: approved" };
    });
    await h.orchestrator.sendAndWait(pageGoal());
    const state = h.states.at(-1);
    assert.equal(state.notice, "runFailed", failure);
    assert.equal(state.tasks.at(-1).status, "blocked", failure);
    assert.notEqual(state.tasks.at(-1).reviewOutcome, "approved", failure);
    assert.equal(reviews, ["removed", "changed"].includes(failure) ? 1 : 0, failure);
  }
});

test("a stopped temporary goal resolves the same host root and resumes only its file review", { timeout: 8000 }, async t => {
  const dir = project(t);
  const scratch = join(dir, "scratch", groupId);
  const reviewing = Promise.withResolvers();
  let work = 0, reviews = 0, root = scratch;
  const h = temporaryGoal(dir, async (_provider, context, _level, { signal }) => {
    if (taskOf(context)) {
      work++;
      writeFileSync(join(scratch, "index.html"), "<html>done</html>");
      return { text: "Saved." };
    }
    if (++reviews > 1) return { text: "Verified.\nREVIEW: approved" };
    reviewing.resolve();
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  }, () => root);
  await h.orchestrator.send(pageGoal());
  await reviewing.promise;
  h.orchestrator.stop(groupId);
  await settled(h.orchestrator);
  root = join(dir, "scratch", "another");
  await assert.rejects(h.orchestrator.continue({ sessionId: groupId }), { errorCode: "GROUP_GOAL_STORAGE_UNAVAILABLE" });
  root = scratch;
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.equal(work, 1);
  assert.equal(reviews, 2);
  assert.equal(h.states.at(-1).tasks.at(-1).reviewOutcome, "approved");
  assert.equal(h.persisted.filter(m => m.role === "user").length, 1);
});

test("the first goal sends stored attachments to a temporary team without putting paths into the goal", async t => {
  const { saveComposerPasteFiles } = await import("../electron/main/composer-paste.ts");
  const { referenceComposerFiles } = await import("../electron/main/composer-file-references.ts");
  const root = project(t);
  const seen = [];
  const h = harness({ projectPath: root, completeTurn: async (_provider, context) => {
    seen.push(JSON.stringify(context.messages));
    return { text: seen.length > 1 ? "Checked.\nREVIEW: approved" : "Pricing compared." };
  } });
  h.session.projectPath = undefined;
  h.session.groupConfig = goalConfig;
  const video = join(root, "native video.mp4");
  writeFileSync(video, "do-not-decode-media-as-text");
  const disk = await referenceComposerFiles(root, groupId, null, [video]);
  const removed = join(root, "removed.mp4");
  writeFileSync(removed, "test");
  const stale = await referenceComposerFiles(root, groupId, null, [removed]);
  rmSync(removed);
  await assert.rejects(h.orchestrator.send({ ...launch(), attachments: stale }), { errorCode: "FILE_NOT_FOUND" });
  const pasted = await saveComposerPasteFiles(root, groupId, [
    { name: "reference.txt", mimeType: "text/plain", data: new TextEncoder().encode("Fixture price: 65").buffer },
  ]);
  for (const attachments of [
    [{ ...pasted[0], kind: "quote", text: "quote" }],
    Array(21).fill(pasted[0]),
    [{ ...disk[0], path: pasted[0].path }],
    await referenceComposerFiles(root, "another-team", null, [video]),
  ]) {
    await assert.rejects(h.orchestrator.send({ ...launch(), attachments }));
  }
  assert.equal(h.persisted.length, 0);
  await h.orchestrator.sendAndWait({ ...launch(), attachments: [...disk, ...pasted] });
  assert.deepEqual(h.persisted[0].attachments.map(a => a.name), ["native video.mp4", "reference.txt"]);
  assert.equal(h.persisted[0].content, "Compare pricing");
  assert.equal(h.persisted[0].attachments[0].localReference, disk[0].localReference);
  assert.match(seen[0], /Fixture price: 65/);
  assert.match(seen[0], /native video.mp4/);
  assert.doesNotMatch(seen[0], /do-not-decode-media-as-text/);
  assert.equal(h.states.at(-1).tasks.at(-1).reviewOutcome, "approved");
});

test("a stopped goal continues its pending review without repeating work or accepting another launch", { timeout: 8000 }, async t => {
  const reviewing = Promise.withResolvers();
  let work = 0;
  let reviews = 0;
  const h = harness({ projectPath: project(t), completeTurn: async (_provider, context, _level, { signal }) => {
    if (taskOf(context)) { work++; return { text: "Price A: 1. Price B: 2." }; }
    if (++reviews > 1) return { text: "A is cheaper.\nREVIEW: approved" };
    reviewing.resolve();
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  } });
  h.session.groupConfig = goalConfig;
  const first = h.orchestrator.send(launch());
  await assert.rejects(h.orchestrator.send(launch()), { errorCode: "INVALID_ARGUMENT" });
  await first;
  await reviewing.promise;
  await assert.rejects(h.orchestrator.send(launch()), { errorCode: "INVALID_ARGUMENT" });
  assert.equal(h.orchestrator.stop(groupId), true);
  await settled(h.orchestrator);
  assert.equal(h.states.at(-1).resumable, true);
  assert.deepEqual(h.states.at(-1).tasks.map(t => t.status), ["done", "pending"]);
  await assert.rejects(h.orchestrator.send(launch()), { errorCode: "INVALID_ARGUMENT" });
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.equal(work, 1);
  assert.equal(reviews, 2);
  assert.equal(h.states.at(-1).tasks.at(-1).reviewOutcome, "approved");
  assert.equal(h.persisted.filter(m => m.role === "user").length, 1);
});

test("a rejected goal review is terminal, never followed by a success summary", async t => {
  for (const footer of ["REVIEW: changes_requested", "REVIEW: blocked", ""]) {
    const h = harness({ projectPath: project(t), completeTurn: async (_provider, context) =>
      ({ text: taskOf(context) ? "Price A: 1." : `Missing price B.\n${footer}` }) });
    h.session.groupConfig = goalConfig;
    await h.orchestrator.sendAndWait(launch());
    assert.equal(h.states.at(-1).notice, "runFailed");
    assert.equal(h.states.at(-1).tasks.at(-1).status, "blocked");
    assert.equal(replies(h.persisted).length, 2);
    assert.equal(replies(h.persisted).at(-1).content, "Missing price B.");
  }
});

test("changed activation or forged assignments cannot append a goal, and a pre-existing file does not count", async t => {
  const dir = project(t);
  const members = [roster[0], { ...roster[1], role: "Research Analyst", permissionPreset: "edit", tools: ["Read", "Write"],
    scope: { mode: "projects", projects: [join(dir, "elsewhere")] } }];
  const h = harness({ projectPath: dir, members, completeTurn: async () => ({ text: "Claimed delivery" }) });
  h.session.groupConfig = goalConfig;
  await assert.rejects(h.orchestrator.send(launch()), { errorCode: "INVALID_ARGUMENT" });
  members[1].scope.projects = [dir];
  await assert.rejects(h.orchestrator.send(launch([{ ...goalTask, status: "done" }])), { errorCode: "INVALID_ARGUMENT" });
  assert.equal(h.persisted.length, 0);
  writeFileSync(join(dir, "table.csv"), "old price");
  await h.orchestrator.sendAndWait(launch([{ ...goalTask, outputs: ["table.csv"] }]));
  assert.deepEqual(h.states.at(-1).tasks.map(t => t.note), ["missingOutput", "upstream"]);
  assert.equal(h.states.at(-1).notice, "runFailed");
  assert.equal(replies(h.persisted).length, 1);
});
