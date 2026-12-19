import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage, normalizeContext } from "@earendil-works/pi-ai";
import { genericModelConfig } from "@pi-desktop/agent-runtime";
import { boundedGroupContext } from "../electron/main/services/group-context.ts";
import { requestGroupDecision } from "../electron/main/services/group-decision.ts";
import { employeeScope, jobAllowsTool } from "../electron/main/services/employee-scope.ts";
import { extractFirstJsonObject } from "../electron/main/services/group-router.ts";
import { GroupToolQueue, GroupToolRun } from "../electron/main/services/group-tools.ts";
import { GroupOrchestrator } from "../electron/main/services/group-orchestrator.ts";
import { applyRoundProtocol } from "../electron/main/services/group-protocol.ts";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

function makeEmployee(id, displayName, role, extra = {}) {
  return {
    id, name: id, displayName, role, category: "general", avatarTone: "indigo", avatarGlyph: displayName[0],
    description: "test member", tools: ["Read", "Glob", "Grep", "Write", "Edit", "Bash"],
    permissionPreset: "auto", knowledgeSources: [], memoryEnabled: false, enabled: true, scope: "all",
    path: `/tmp/${id}.md`, updatedAt: new Date().toISOString(), ...extra,
  };
}

function makeInMemoryHost(session, members) {
  const persisted = session.messages;
  const ledger = new Map();
  const byId = new Map(members.map((m) => [m.id, m]));
  return {
    persisted,
    ledger,
    async call(method, params) {
      if (method === "session.get") return { session: { ...session, messages: [...persisted] } };
      if (method === "session.appendMessage") { persisted.push(params.message); return { ok: true }; }
      if (method === "session.replaceAssistantMessage") {
        const idx = persisted.findIndex((m) => m.id === params.message.id);
        if (idx < 0) return { replaced: false };
        persisted[idx] = params.message;
        return { replaced: true };
      }
      if (method === "agents.read") {
        const record = byId.get(params.id);
        return record ? { subagent: record, body: "" } : { subagent: null };
      }
      if (method === "groupRuns.upsert") {
        const prev = ledger.get(params.sessionId);
        if (prev && prev.runId !== params.runId && !params.allowReplace) return { ok: false, stale: true };
        if (prev && prev.runId === params.runId && params.seq < prev.seq) return { ok: false, stale: true };
        ledger.set(params.sessionId, structuredClone(params));
        return { ok: true, stale: false };
      }
      if (method === "groupRuns.get") return { run: ledger.get(params.sessionId) ?? null };
      if (method === "groupRuns.list") return { runs: [...ledger.values()].filter((r) => ["running", "paused", "waiting"].includes(r.status)) };
      if (method === "groupRuns.delete") { ledger.delete(params.sessionId); return { ok: true }; }
      return {};
    },
  };
}

test("failed turn preserves partial streamed text, failureDetail, and monotonic runId/seq", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "group-arch-"));
  try {
    const members = [makeEmployee("a", "Alice", "Software Engineer"), makeEmployee("b", "Bob", "System Architect")];
    const session = {
      id: "g-fail", title: "Team", mode: "agent", sessionKind: "group", messages: [],
      groupConfig: { memberIds: ["a", "b"], leaderId: "a", mode: "discuss", maxRounds: 2 },
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    const host = makeInMemoryHost(session, members);
    const states = [];
    const reqId = "20261219084500123456789AbCdEfGhIjKlMnOp";
    const orchestrator = new GroupOrchestrator({
      dataDir,
      getHost: () => host,
      emitAgentEvent() {},
      emitGroupState: (st) => states.push(st),
      retryDelaysMs: [0],
      resolveEmployeeLaunch: async () => ({
        provider: { id: "starai", name: "StarAI", modelId: "m1", apiKey: "test", modelConfig: genericModelConfig("m1", "https://example.invalid") },
        providerId: "starai", modelId: "m1", thinkingLevel: "off",
      }),
      completeTurn: async (_p, _ctx, _t, opts) => {
        opts?.onText?.("Halfway through the analysis...");
        throw Object.assign(new Error("stream dropped"), {
          errorCode: "STREAM_FAILED",
          data: { retriable: true, phase: "stream", providerStatus: 502, requestId: reqId, attempts: 4 },
        });
      },
    });
    await orchestrator.sendAndWait({ sessionId: "g-fail", text: "@Alice analyze" });
    const errMsg = host.persisted.find((m) => m.role === "assistant");
    assert.equal(errMsg.status, "error");
    assert.equal(errMsg.content, "Halfway through the analysis...");
    assert.deepEqual(errMsg.routeMeta.failureDetail, {
      code: "STREAM_FAILED",
      providerStatus: 502,
      requestId: reqId,
      phase: "stream",
      attempts: 4,
    });
    assert.ok(states.length >= 2);
    const runId = states[0].runId;
    assert.ok(runId?.startsWith("group-run:"));
    assert.ok(states.every((s) => s.runId === runId));
    for (let i = 1; i < states.length; i++) assert.ok(states[i].seq > states[i - 1].seq);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("read-only tools keep worker retryable while mutating tools lock retry", async () => {
  const queue = new GroupToolQueue();
  const toolRun = new GroupToolRun(queue);
  const faux = createFauxCore({ api: "openai-responses", provider: "fixture" });
  faux.setResponses([
    fauxAssistantMessage([{ type: "toolCall", id: "r1", name: "Read", arguments: { path: "a.txt" } }], { stopReason: "toolUse" }),
    fauxAssistantMessage([{ type: "text", text: "ok" }]),
  ]);
  const worker = toolRun.forEmployee({
    session: { id: "s1", mode: "agent", sessionKind: "group" },
    profile: makeEmployee("eng", "Eng", "Software Engineer"),
    round: 1, stage: "work",
    launch: {
      provider: { id: "fixture", name: "Fixture", modelId: "m1", apiStyle: "responses", baseUrl: "https://example.invalid/v1", authKind: "none", supportsReasoning: false, supportedThinkingLevels: ["off"] },
      providerId: "fixture", modelId: "m1", thinkingLevel: "off",
    },
    deps: {
      dataDir: "/tmp", getHost: () => null, emitAgentEvent() {}, emitGroupState() {},
      resolveEmployeeLaunch: async () => { throw new Error("unused"); },
      completeTurn: async () => ({ text: "" }),
      executeTool: async () => ({ ok: true, content: "hello" }),
      employeeStream: (model, ctx, opts) => faux.streamSimple(model, normalizeContext(ctx), opts),
    },
    signal: new AbortController().signal,
    turnId: "group-run:test",
  });
  await worker.complete({ messages: [{ role: "user", content: "read a.txt", timestamp: 1 }], tools: worker.tools }, "aff", 12000);
  assert.equal(worker.canRetry(), true, "Read-only tool must not disable retry/recovery");
  assert.equal(toolRun.canRepair(1, "eng"), true);
});

test("supervisor decision falls back across candidates and parses JSON wrapped in prose", async () => {
  const tried = [];
  const request = requestGroupDecision(
    {
      dataDir: "/tmp", getHost: () => null, emitAgentEvent() {}, emitGroupState() {},
      resolveDecisionCandidates: async () => [
        { providerId: "starai-managed-flash", modelId: "deepseek-v4.1-flash" },
        { providerId: "starai-managed-leader", modelId: "claude-opus-5-5" },
      ],
      resolveEmployeeLaunch: async ({ overridePin }) => ({
        provider: { id: overridePin.providerId, name: "StarAI", modelId: overridePin.modelId, apiKey: "test", modelConfig: genericModelConfig(overridePin.modelId, "https://example.invalid") },
        providerId: overridePin.providerId, modelId: overridePin.modelId, thinkingLevel: "off",
      }),
      completeTurn: async (provider) => {
        tried.push(provider.modelId);
        if (provider.modelId === "deepseek-v4.1-flash") throw Object.assign(new Error("timeout"), { errorCode: "TIMEOUT" });
        return { text: 'Sure, here is the decision: {"action":"done"} thanks.' };
      },
    },
    { id: "s1", providerId: "starai-managed-flash", sessionKind: "group", mode: "agent" },
    { memberIds: ["a", "b"], mode: "handoff" },
    new AbortController().signal,
    () => {},
  );
  const raw = await request({ system: "supervise", transcript: "[]", query: "go", maxOutputTokens: 120 });
  assert.deepEqual(tried, ["deepseek-v4.1-flash", "claude-opus-5-5"]);
  const parsed = extractFirstJsonObject(raw, (obj) => typeof obj.action === "string");
  assert.deepEqual(parsed, { action: "done" });
});

test("durable ledger restores paused run and continues after creating a fresh orchestrator instance", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "group-ledger-"));
  try {
    const members = [makeEmployee("a", "Alice", "Product Director"), makeEmployee("b", "Bob", "Software Engineer")];
    const session = {
      id: "g-resume", title: "Team", mode: "agent", sessionKind: "group", messages: [],
      groupConfig: { memberIds: ["a", "b"], leaderId: "a", mode: "handoff", maxTurns: 1 },
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    const host = makeInMemoryHost(session, members);
    const makeOrch = (reply) => new GroupOrchestrator({
      dataDir, getHost: () => host, emitAgentEvent() {}, emitGroupState() {},
      retryDelaysMs: [],
      resolveEmployeeLaunch: async () => ({
        provider: { id: "starai", name: "StarAI", modelId: "m1", apiKey: "test", modelConfig: genericModelConfig("m1", "https://example.invalid") },
        providerId: "starai", modelId: "m1", thinkingLevel: "off",
      }),
      completeTurn: async () => ({ text: reply }),
    });
    const first = makeOrch("Brief done.");
    await first.sendAndWait({ sessionId: "g-resume", text: "Build the feature" });
    assert.equal(host.ledger.get("g-resume")?.status, "paused");

    const restarted = makeOrch("Implemented.");
    const hydrated = await restarted.hydrateFromHost();
    assert.equal(hydrated.length, 1);
    assert.equal(hydrated[0].resumable, true);
    await restarted.continue({ sessionId: "g-resume" });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(host.persisted.filter((m) => m.role === "assistant").map((m) => m.senderEmployeeId), ["a", "b"]);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("legacy wait offers require the original live handoff, intact guards and no unresolved question", async () => {
  const sessionId = "g-wait";
  for (const variant of ["question", "protocol", "payment", "ambiguous", "owner", "tasks", "guards", "missing goal", "mention", "failed",
    "changed tail", "same id", "new request", "changed roster", "changed ledger", "missing member", "valid"]) {
    const members = [makeEmployee("a", "Alice", "Product Director"), makeEmployee("b", "Bob", "Software Engineer")];
    const session = { id: sessionId, sessionKind: "group", mode: "agent",
      groupConfig: { memberIds: ["a", "b"], leaderId: "a", mode: "handoff", maxTurns: 12, maxRounds: 4 },
      messages: [{ id: "ask", role: "user", status: "complete", content: "Review the existing assets together." },
        { id: "report", role: "assistant", senderEmployeeId: "a", status: "complete", content: "Ready.\n@Bob 接棒",
          routeMeta: { round: 1, maxRounds: 4, kind: "handoff", brief: true } }] };
    const host = makeInMemoryHost(session, members);
    const configKey = JSON.stringify(["handoff", ["a", "b"], [], "a", "smart", 4]);
    const row = { sessionId, runId: "old", seq: 8, status: "waiting", requestId: "ask", configKey,
      state: { sessionId, runId: "old", seq: 8, running: false, notice: "awaitingUser", round: 1, turnsStarted: 1,
        completedSpeakerIds: ["a"], routeKind: "handoff", awaitingSpeakerIds: ["a"] },
      waiting: { owner: "a", lastId: "report", configKey },
      toolState: { paid: ["GenerateVideo"], commands: ["prior"], changes: ["write"], receipts: ["recorded"], unsafeToRepeat: ["1:a"] } };
    host.ledger.set(sessionId, row);
    const [request, report] = session.messages;
    if (variant === "question") report.content += "\n@用户 继续吗？";
    if (variant === "protocol") report.routeMeta.askedUser = true;
    if (variant === "payment") report.content = "请确认费用。\n@Bob 接棒";
    if (variant === "ambiguous") report.content = "Awaiting a decision.";
    if (variant === "owner") row.waiting.owner = "b";
    if (variant === "tasks") row.state.tasks = [{ id: "pending" }];
    if (variant === "guards") delete row.toolState.changes;
    if (variant === "missing goal") request.content = "继续";
    if (variant === "mention") request.content = "@Alice check this only";
    if (variant === "failed") report.status = "error";
    const before = structuredClone(row);
    let launches = 0;
    const restart = new GroupOrchestrator({ getHost: () => host, emitAgentEvent() {}, emitGroupState() {},
      resolveDecisionPin: async () => { launches++; }, resolveEmployeeLaunch: async () => { launches++; } });
    const [offer] = await restart.hydrateFromHost();
    assert.deepEqual(host.ledger.get(sessionId), before);
    assert.equal(launches, 0);
    if (["changed tail", "same id", "new request", "changed roster", "changed ledger", "missing member", "valid"].includes(variant)) {
      assert.equal(offer?.notice, "reviewPending", variant);
      if (variant === "changed tail") session.messages.push({ ...report, id: "another" });
      if (variant === "same id") report.content = "Different content.\n@Bob 接棒";
      if (variant === "new request") session.messages.push({ ...request, id: "next" });
      if (variant === "changed roster") session.groupConfig.mutedIds = ["b"];
      if (variant === "changed ledger") row.runId = "newer";
      if (variant === "missing member") members[1].enabled = false;
      if (variant === "valid") continue;
    } else assert.ok(!offer?.resumable, variant);
    await assert.rejects(restart.continue({ sessionId }), { errorCode: "INVALID_ARGUMENT" }, variant);
    assert.equal(launches, 0);
    assert.ok(host.ledger.has(sessionId));
  }
});

test("explicit groupDisciplines unlocks tools for custom titles and applyRoundProtocol prioritizes structured signals", () => {
  const locked = makeEmployee("c1", "Custom1", "Growth Partner");
  assert.equal(employeeScope(locked).kind, "custom");
  assert.equal(jobAllowsTool(locked, "work", "Write", { path: "notes.md" }), false);

  const unlocked = makeEmployee("c2", "Custom2", "Growth Partner", { groupDisciplines: ["document", "code", "shell"] });
  assert.equal(jobAllowsTool(unlocked, "work", "Write", { path: "index.ts" }), true);
  assert.equal(jobAllowsTool(unlocked, "work", "Bash"), true);

  const signals = new Map([["a", {
    handoff: { targetId: "b", summary: "Ready" },
    askUser: { question: "Ship it?", proposedTargetId: "b" },
  }]]);
  const proto = applyRoundProtocol({
    roundSignals: signals,
    coordination: null,
    round: 1,
    profiles: [makeEmployee("a", "A", "Product Director"), makeEmployee("b", "B", "Software Engineer")],
    config: { memberIds: ["a", "b"], mode: "handoff" },
    attemptedIds: ["a"], admittedIds: ["a"], allowHandoff: true, outcomeAwaiting: [],
  });
  assert.deepEqual(proto.baton, ["b"]);
  assert.deepEqual(proto.awaiting, ["a"]);
});

test("boundedGroupContext appends dynamic references at the tail to preserve prompt prefix cache", () => {
  const history = [
    { id: "u1", role: "user", content: "First question", status: "complete" },
    { id: "a1", role: "assistant", senderEmployeeId: "a", content: "First answer", status: "complete" },
    { id: "u2", role: "user", content: "Follow up on ocean", status: "complete" },
  ];
  const ctx = boundedGroupContext(
    { systemPrompt: "Stable system prompt" },
    history, "a",
    { sources: new Map(), warnings: new Set(), hasImages: false },
    { providerId: "starai", modelId: "m1", provider: { id: "starai", name: "StarAI", modelId: "m1", apiKey: "test", modelConfig: genericModelConfig("m1", "https://example.invalid") } },
    undefined,
    { memberIds: ["a"], mode: "discuss" },
    { decisions: [{ messageId: "old-d1", text: "Use blue theme" }], matches: [] },
    "designer",
  );
  assert.equal(ctx.systemPrompt, "Stable system prompt");
  assert.doesNotMatch(String(ctx.messages[0].content), /Group references:/);
  assert.match(String(ctx.messages.at(-1).content), /Group references:/);
});
