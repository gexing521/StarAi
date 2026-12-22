import assert from "node:assert/strict";
import test from "node:test";
import { handoffSupervisor, supervisedBoard } from "../electron/main/services/group-supervision.ts";
import { GroupTaskBoard } from "../electron/main/services/group-task-board.ts";
import { resolveProtocolTaskBoard } from "../electron/main/services/group-protocol.ts";

const roster = ["director", "artist", "engineer"].map((id, i) => ({
  id, name: id, role: id, displayName: ["导演", "美术", "工程师"][i], enabled: true,
}));
const reply = (from, content, round = 1) => ({ id: `msg-${round}`, role: "assistant", status: "complete",
  senderEmployeeId: from, content, routeMeta: { kind: "handoff", round, brief: round === 1 } });
const draft = { id: "draft", title: "合成并导出样片", assignee: "engineer", outputs: ["preview.mp4"] };
const review = { id: "gate", title: "审看样片并给出修改意见", assignee: "director", dependsOn: ["draft"] };
const final = { id: "final", title: "根据意见修正并导出最终成片", assignee: "engineer", dependsOn: ["gate"], outputs: ["final.mp4"] };
const goal = "制作并导出最终 MP4 短片";
const plan = (...tasks) => ({ action: "plan", tasks });
const start = [reply("director", "分镜已定，先制作样片，再审片并导出成片。")];
async function simulate(decisions, { replies = start, coordination, userText = goal, budget = () => false, ...extra } = {}) {
  const calls = [], observations = [], states = [];
  const sup = handoffSupervisor({ sessionId: "test", userText, roster, members: roster, continuous: true,
    current: () => true, signal: new AbortController().signal, overBudget: () => budget(calls.length),
    request: async input => {
      const i = calls.length;
      calls.push({ ...input, data: JSON.parse(input.transcript) });
      return decisions[i] ? JSON.stringify(decisions[i]) : null;
    }, record: (_, event) => observations.push(event), ...extra });
  const step = await sup.settle({ brief: replies.at(-1).routeMeta.brief, round: replies.at(-1).routeMeta.round,
    remainingTurns: Infinity, replies, coordination, eligible: true, tools: {}, intended: new Set(),
    publish: s => states.push(s), onWait: () => assert.fail("unexpected wait") });
  return { calls, observations, states, step, sup };
}

test("a preview-only plan gets actionable feedback; the corrected board preserves the review gate and export", async () => {
  const h = await simulate([plan(draft, review), plan(draft, review, final)]);
  assert.ok(h.calls[0].data.allowedDecisions.some(d => d.action === "plan"));
  assert.match(h.calls[1].system, /missing_delivery_step/);
  assert.equal(h.step.kind, "board");
  const board = h.step.coordination.board;
  assert.equal(board.snapshot()[1].kind, "review");
  assert.deepEqual(board.plan(10).speakers.map(x => x.id), ["engineer"]);
  await board.settle([reply("engineer", "Preview", 2)], [], async () => "present");
  assert.ok(board.plan(10).reviewerIds.includes("director"));
  await board.settle([reply("director", "Fix contrast.\nREVIEW: changes_requested", 3)], [], async () => assert.fail());
  const restored = GroupTaskBoard.restore(JSON.parse(JSON.stringify(board.snapshot())), roster[0], roster);
  assert.equal(restored.snapshot()[1].reviewOutcome, "changes_requested");
  assert.deepEqual(restored.plan(10).speakers.map(x => x.id), ["engineer"]);
  assert.equal(restored.snapshot()[2].status, "running");
});

test("a review file is not silently dropped, and feedback contains no model paths or names", async () => {
  const h = await simulate([plan(draft, { ...review, outputs: ["private-review.md"] }, final),
    plan(draft, { ...review, kind: "review" }, final)]);
  assert.equal(h.step.kind, "board");
  assert.match(h.calls[1].system, /review_output_forbidden/);
  assert.match(h.calls[1].system, /tasks\[1\].outputs/);
  assert.doesNotMatch(JSON.stringify(h.observations) + h.calls[1].system, /private-review|preview\.mp4/);
});

test("an explicit final video cannot finish on a preview or an unchecked claim", async () => {
  const replies = [...start, reply("engineer", "样片已导出，尚未导出最终成片。", 2)];
  const h = await simulate([{ action: "done" }, { action: "done" }], { replies });
  assert.equal(h.step.kind, "pause");
  assert.equal(h.states.at(-1).reviewIssue, "delivery");
  assert.ok(h.calls.every(c => !c.data.allowedDecisions.some(d => d.action === "done")));
});

test("all board entries reject lead production and accept a dependent read-only review", () => {
  const source = tasks => resolveProtocolTaskBoard({ taskPlan: tasks }, roster[0], roster);
  assert.equal(source([draft, { ...review, kind: "work" }]), null);
  assert.equal(source([draft, { ...review, kind: "review", title: "执行脚本重新渲染视频" }]), null);
  const tasks = source([draft, { ...review, kind: "review" }, final])?.tasks;
  assert.ok(tasks);
  assert.ok(supervisedBoard(roster, "director", tasks));
  assert.equal(supervisedBoard(roster, "director", tasks.map(t => ({ ...t, kind: undefined }))), null);
});

test("a bounded plan-only repair accepts exactly one enumerated choice, never arbitrary dispatch", async () => {
  for (const [pick, expected] of [[{ choice: "1" }, "assign"], [{ choice: "1", next: "engineer" }, "pause"],
    [{ choice: "99" }, "pause"], [{ action: "continue", next: "artist" }, "pause"]]) {
    const h = await simulate([plan(), plan(), pick]);
    assert.equal(h.step.kind, expected);
    assert.equal(h.calls.length, 3);
    assert.deepEqual(h.calls[2].data.choices.map(d => d.next), ["artist", "engineer", undefined]);
    assert.equal(h.calls[2].data.allowedDecisions, undefined);
    if (expected === "assign") assert.equal(h.step.next, "artist");
    assert.deepEqual(h.observations.map(o => o.attempt), [1, 2, 3]);
  }
  const h = await simulate([plan(), plan(), { choice: "1" }], { budget: n => n >= 2 });
  assert.equal(h.calls.length, 2);
  assert.equal(h.states.at(-1).notice, "tokenLimit");
  const wait = await simulate([{ action: "wait" }, plan(), { choice: "1" }]);
  assert.equal(wait.calls.length, 2);
  assert.equal(wait.step.kind, "pause");
});

test("only safe error codes and field positions reach correction prompts", async () => {
  const turn = { action: "continue", next: "artist" };
  for (const [decision, code] of [
    [{ ...turn, reason: "private-label" }, "extra_field"], [plan({ ...draft, assignee: "director" }), "lead_production_forbidden"],
    [plan({ ...draft, dependsOn: ["private-label"] }), "unknown_dependency"], [plan({ ...draft, dependsOn: ["gate"] }, review), "dependency_cycle"],
    [plan({ ...draft, outputs: ["../private-label"] }), "invalid_output_path"], [plan(), "invalid_task_count"],
    [plan({ ...draft, assignee: "private-label" }), "invalid_task_owner"], [{ action: "private-label" }, "unknown_action"],
  ]) {
    const h = await simulate([decision, turn]);
    assert.equal(h.observations[0].validationCode, code);
    assert.ok(h.calls[1].system.includes(code));
    assert.doesNotMatch(JSON.stringify([h.calls[1], h.observations]), /private-label/);
    assert.equal(h.step.next, "artist");
  }
  assert.equal((await simulate([{ ...turn, next: "美术" }])).step.next, "artist");
});

test("a blocked or incomplete review never unlocks a downstream export; a terminal approval is not repeated", async () => {
  for (const verdict of ["blocked", "changes_requested", "no-result", "approved"]) {
    const tasks = [draft, review, ...(verdict === "approved" ? [] : [{ ...final, title: "Export only" }])];
    const { board } = resolveProtocolTaskBoard({ taskPlan: tasks }, roster[0], roster);
    board.plan(10);
    await board.settle([reply("engineer", "ready", 2)], [], async () => "present");
    board.plan(10);
    await board.settle([reply("director", `Review evidence.\nREVIEW: ${verdict}`, 3)], [], async () => assert.fail());
    const restored = GroupTaskBoard.restore(board.snapshot(), roster[0], roster);
    if (verdict === "approved") assert.deepEqual(restored.plan(10).speakers, []);
    else {
      assert.equal(restored.snapshot()[2].status, "blocked");
      assert.equal(restored.plan(10).routeKind, "summary");
    }
  }
});

test("a final file must be a verified project file, not a preview, stale claim, directory or symlink escape", async t => {
  const { mkdirSync, mkdtempSync, writeFileSync, symlinkSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { verifiedDelivery, deliveryRequirement } = await import("../electron/main/services/group-delivery-check.ts");
  const dir = mkdtempSync(join(process.env.PI_SCRATCH_DIR || tmpdir(), "group-output-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "project");
  mkdirSync(root);
  const check = (file, query = "交付 MP4 文件") => verifiedDelivery(query, [reply("engineer", "done", 2)],
    [{ ...final, status: "done", outputs: [file] }], root);
  writeFileSync(join(root, "preview.mp4"), "sample");
  assert.equal(await check("preview.mp4"), false);
  assert.equal(await check("preview.mp4", "仅导出样片 MP4"), true);
  assert.equal(deliveryRequirement("仅分析如何导出 MP4").work, false);
  assert.equal(deliveryRequirement("核对已有交付").work, false);
  const output = join(root, "final.mp4");
  writeFileSync(output, "");
  assert.equal(await check("final.mp4"), false);
  writeFileSync(output, "fixture");
  assert.equal(await check("final.mp4"), true);
  assert.equal(await verifiedDelivery(goal, [reply("engineer", "Delivered final.mp4", 2)], undefined, root), false);
  rmSync(output);
  assert.equal(await check("final.mp4"), false);
  mkdirSync(output);
  assert.equal(await check("final.mp4"), false);
  if (process.platform !== "win32") {
    writeFileSync(join(dir, "outside.mp4"), "outside");
    symlinkSync(join(dir, "outside.mp4"), join(root, "link.mp4"));
    assert.equal(await check("link.mp4"), false);
  }
});

test("a failed delivery or review correction cannot turn into an unplanned first step", async () => {
  for (const bad of [plan(draft, review), plan(draft, { ...review, outputs: ["feedback.md"] }, final)]) {
    const h = await simulate([bad, bad, { choice: "1" }]);
    assert.equal(h.calls.length, 2);
    assert.equal(h.step.kind, "pause");
    assert.equal(h.states.at(-1).notice, "reviewPending");
  }
});

test("restoration rejects contradictory review decisions and cannot turn requested changes into export-only work", () => {
  const { tasks } = resolveProtocolTaskBoard({ taskPlan: [draft, review, final] }, roster[0], roster);
  const saved = tasks.map((task, i) => ({ ...task, status: i === 2 ? "pending" : "done" }));
  const restore = (gate, work = {}, input = {}) => GroupTaskBoard.restore([
    { ...saved[0], ...input }, { ...saved[1], ...gate }, { ...saved[2], ...work },
  ], roster[0], roster);
  assert.ok(restore({ reviewOutcome: "changes_requested" }));
  assert.equal(restore({ reviewOutcome: "changes_requested" }, { title: "Export only" }), null);
  assert.equal(restore({ reviewOutcome: "approved", status: "pending" }), null);
  assert.equal(restore({ reviewOutcome: "approved" }, {}, { status: "pending" }), null);
  assert.equal(restore({ status: "pending" }, { status: "done" }), null);
});

test("a final movie without a requested format needs a real output receipt, not a text claim", async t => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { verifiedDelivery } = await import("../electron/main/services/group-delivery-check.ts");
  const root = mkdtempSync(join(process.env.PI_SCRATCH_DIR || tmpdir(), "movie-evidence-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "video.mov");
  writeFileSync(path, "fixture");
  const replies = [...start, reply("engineer", "成片已交付 video.mov", 2)];
  const receipt = { employee: "engineer", toolName: "Bash", ok: true, paths: [path] };
  const check = (query, record) => verifiedDelivery(query, replies, undefined, root,
    record && { snapshot: () => ({ receipts: [JSON.stringify(record)] }) });
  for (const query of ["制作最终短片", "制作像素风 MV", "导出成片"]) {
    assert.equal(await check(query), false);
    assert.equal(await check(query, { ...receipt, ok: false }), false);
    assert.equal(await check(query, { ...receipt, employee: "director" }), false);
    assert.equal(await check(query, receipt), true);
  }
  assert.equal(await check("制作视频脚本"), true);
  assert.equal(await check("仅分析如何导出最终短片"), true);
});

test("an MV beside a source track requires the requested video format, not the input audio format", async () => {
  const { deliveryRequirement } = await import("../electron/main/services/group-delivery-check.ts");
  const request = "直到完成这个mv的mp4文件  生成的文件放在mp3同级文件夹中";
  assert.deepEqual(deliveryRequirement(request), { work: true, type: "mp4", finalVideo: true });
  assert.equal(deliveryRequirement("制作 MP4 文件").type, "mp4");
  assert.equal(deliveryRequirement("生成视频").finalVideo, true);
  assert.equal(deliveryRequirement("只想让你分析如何导出这个 MP4").work, false);
  const h = await simulate([plan(draft, review), plan(draft, review, final)], { userText: request });
  assert.equal(h.observations[0].validationCode, "missing_delivery_step");
  assert.equal(h.step.kind, "board");
  assert.ok(h.calls.every(call => call.maxOutputTokens >= 1000));
});

test("mid-relay planning preserves the opening lead, requires outputs and never borrows old authority", async () => {
  const replies = [...start, reply("engineer", "Measured the inputs", 2)];
  const exportTask = { ...final, dependsOn: [] };
  const h = await simulate([plan({ ...exportTask, assignee: "director" }), plan(exportTask)], { replies });
  assert.equal(h.observations[0].validationCode, "lead_production_forbidden");
  assert.equal(h.step.coordination.supervisedLeadId, "director");
  const missing = await simulate([plan({ ...exportTask, outputs: [] }), plan(exportTask)], { replies });
  assert.equal(missing.observations[0].validationCode, "missing_delivery_step");
  assert.equal(missing.step.kind, "board");
  for (const extra of [{ continuous: false }, { userText: "仅分析如何导出 MP4" }, { userText: "只读复核，禁止制作视频" },
    { cue: { goal, prior: [], owner: "" } }, { deliveryTasks: () => [{ ...exportTask, status: "done" }] }]) {
    const run = await simulate([plan(exportTask)], { replies, ...extra });
    assert.ok(!run.calls[0].data.allowedDecisions.some(d => d.action === "plan"));
  }
});

test("a production review cannot bounce to another reviewer or silently fail the delivery", async () => {
  const checked = reply("director", "Approved the analysis. Export next.", 3);
  checked.routeMeta.returnReview = true;
  const replies = [...start, reply("engineer", "Analysis complete", 2), checked];
  for (const action of ["recover", "continue"]) {
    const h = await simulate([{ action, next: "engineer" }, { action: "blocked" }], { replies });
    assert.equal(h.step.kind, "pause");
    assert.equal(h.states.at(-1).reviewIssue, "delivery");
    assert.equal(h.sup.pendingCueReview, checked.id);
    assert.ok(h.calls[0].data.allowedDecisions.some(d => d.action === "plan"));
    assert.ok(!h.calls[0].data.allowedDecisions.some(d => d.next === "engineer"));
  }
});

test("production bounce protection still permits one validated file correction", async () => {
  const checked = reply("director", "Fix the spelling", 3);
  checked.routeMeta.returnReview = true;
  const replies = [...start, reply("engineer", "Delivered report.txt", 2), checked];
  const userText = "Produce and correct report.txt using peer feedback";
  const revision = { path: "report.txt", change: "Fix the spelling" };
  const h = await simulate([{ action: "continue", next: "engineer", revision }], { replies, userText });
  assert.equal(h.step.kind, "assign");
  assert.deepEqual(h.sup.revisionFor(4, "engineer"), revision);
  const invalid = await simulate([{ action: "continue", next: "engineer", revision: { ...revision, path: "other.txt" } }], { replies, userText });
  assert.equal(invalid.step.kind, "pause");
  assert.equal(invalid.observations[0].validationCode, "invalid_revision");
});

test("format-free production needs a real artifact while message-only requests can close", async () => {
  const replies = [...start, reply("engineer", "Ready for execution", 2)];
  for (const userText of ["严格按照提示词和参考图制作 不要参考之前做的", "导出文件", "Build the application"]) {
    const h = await simulate([{ action: "done" }, plan({ id: "report", assignee: "engineer", title: "Build", outputs: ["artifact.bin"] })], { replies, userText });
    assert.equal(h.observations[0].validationCode, "premature_completion");
    assert.equal(h.step.kind, "board");
  }
  for (const userText of ["制作视频文案", "仅分析如何导出文件", "仅提供文案"]) {
    const h = await simulate([{ action: "done" }], { replies, userText });
    assert.equal(h.step.kind, "end");
  }
});
