import assert from "node:assert/strict";
import { register } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

register(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "helpers/ts-import-hooks.mjs")));

const { applyRoundProtocol, resolveGroupPendingAsk } = await import(
  "../electron/main/services/group-protocol.ts"
);
const { createComputerTakeoverController } = await import(
  "../electron/main/computer-use/takeover.ts"
);

const profiles = [
  {
    id: "emp-pm",
    name: "pm",
    displayName: "产品经理",
    role: "产品经理",
    category: "product",
    avatarTone: "cyan",
    avatarGlyph: "产",
    description: "",
    permissionPreset: "auto",
    tools: ["inherit"],
    knowledgeSources: [],
    memoryEnabled: true,
    skills: [],
    mcpServers: [],
    enabled: true,
    source: "user",
  },
  {
    id: "emp-eng",
    name: "eng",
    displayName: "工程师",
    role: "开发工程师",
    category: "engineering",
    avatarTone: "indigo",
    avatarGlyph: "工",
    description: "",
    permissionPreset: "auto",
    tools: ["inherit"],
    knowledgeSources: [],
    memoryEnabled: true,
    skills: [],
    mcpServers: [],
    enabled: true,
    source: "user",
  },
];

const config = {
  memberIds: ["emp-pm", "emp-eng"],
  leaderId: "emp-pm",
  mode: "handoff",
};

test("applyRoundProtocol builds structured pendingAsk from GroupAskUser protocol signal", () => {
  const roundSignals = new Map([
    [
      "emp-pm",
      {
        askUser: {
          question: "请确认使用哪种风格继续制作？",
          options: ["方案 A：赛博霓虹", "方案 B：水墨国风"],
          proposedTargetId: "emp-eng",
        },
      },
    ],
  ]);

  const result = applyRoundProtocol({
    roundSignals,
    roundResults: [],
    coordination: null,
    round: 1,
    profiles,
    config,
    attemptedIds: [],
    admittedIds: ["emp-pm"],
    allowHandoff: true,
    outcomeAwaiting: [],
  });

  assert.deepEqual(result.awaiting, ["emp-pm"]);
  assert.deepEqual(result.pendingAsk, {
    employeeId: "emp-pm",
    employeeName: "产品经理",
    question: "请确认使用哪种风格继续制作？",
    options: ["方案 A：赛博霓虹", "方案 B：水墨国风"],
    proposedTargetId: "emp-eng",
    proposedTargetName: "工程师",
  });
});

test("pending asks keep adjacent choices, not headings or nested analysis from the report", () => {
  const ask = (content) => resolveGroupPendingAsk({
    awaiting: ["emp-pm"], roundSignals: new Map(), profiles, config,
    roundResults: [{ role: "assistant", status: "complete", senderEmployeeId: "emp-pm", content }],
  });
  const report = "1. Window handling\n   - Problem: pending orders\n   - Rule: check status\n2. Timing\n   - Verify cancellation";
  assert.equal(ask(`${report}\n\n@用户 Which policy?`).options, undefined);
  assert.deepEqual(ask(`${report}\n\n@用户 Which policy?\n- Per order\n- Per course`).options,
    ["Per order", "Per course"]);
  assert.deepEqual(ask("@用户 Which workflow?\nA. Review\n   - Note: slower\nB. Submit").options,
    ["Review", "Submit"]);
});

test("resolveGroupPendingAsk extracts natural-language options and proposed handoff from completed reply", () => {
  const pendingAsk = resolveGroupPendingAsk({
    awaiting: ["emp-pm"],
    roundSignals: new Map(),
    roundResults: [
      {
        id: "m1",
        role: "assistant",
        status: "complete",
        senderEmployeeId: "emp-pm",
        content: [
          "已整理两个版本：",
          "- 方案 1：轻量化改造",
          "- 方案 2：完整重构",
          "@用户 请选择方案，确认后将由 @工程师 开始实现？",
        ].join("\n"),
        routeMeta: {
          kind: "handoff",
          askedUser: true,
          proposedHandoff: { targetId: "emp-eng" },
        },
      },
    ],
    profiles,
    config,
  });

  assert.ok(pendingAsk);
  assert.equal(pendingAsk.employeeId, "emp-pm");
  assert.equal(pendingAsk.proposedTargetId, "emp-eng");
  assert.equal(pendingAsk.proposedTargetName, "工程师");
  assert.deepEqual(pendingAsk.options, ["方案 1：轻量化改造", "方案 2：完整重构"]);
  assert.match(pendingAsk.question, /请选择方案/);
});

test("ComputerTakeoverController blocks agent steps while paused and wakes immediately on resume or abort", async () => {
  const takeover = createComputerTakeoverController();
  const observed = [];
  const unsubscribe = takeover.subscribe((paused) => observed.push(paused));

  assert.equal(takeover.isPaused(), false);
  await takeover.waitIfPaused(new AbortController().signal);

  takeover.setPaused(true);
  assert.equal(takeover.isPaused(), true);
  assert.deepEqual(observed, [true]);

  let resumed = false;
  const controller = new AbortController();
  const waiting = takeover.waitIfPaused(controller.signal).then(() => {
    resumed = true;
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(resumed, false, "must stay blocked while human has control");

  takeover.setPaused(false);
  await waiting;
  assert.equal(resumed, true);
  assert.deepEqual(observed, [true, false]);

  // Abort while paused rejects immediately with TURN_ABORTED
  takeover.setPaused(true);
  const abortCtrl = new AbortController();
  const aborting = takeover.waitIfPaused(abortCtrl.signal);
  abortCtrl.abort();
  await assert.rejects(aborting, (err) => err?.code === "TURN_ABORTED");

  takeover.reset();
  assert.equal(takeover.isPaused(), false);
  unsubscribe();
});
