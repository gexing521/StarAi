#!/usr/bin/env node
/**
 * Isolated end-to-end verification for StarAI Custom AI Employees & Group Chat.
 *
 * Boots the real Rust `host-core` binary against a temporary data directory &
 * isolated HOME, then exercises:
 *   1. Creating custom AI employees via `agents.create` with rich employee frontmatter
 *   2. Local knowledge indexing, search, bounded read, and symlink-escape rejection
 *   3. Creating a `sessionKind: "group"` session & mutating `session.updateGroupConfig`
 *   4. Running a real multi-employee turn via `GroupOrchestrator` against `host-core`
 *   5. Reloading the durable session from SQLite + JSONL and verifying `senderEmployeeId`,
 *      `senderSnapshot`, `routeMeta`, and `citations` survive persistence losslessly
 *   6. Exporting `.starai-team.zip` (stripping secrets) and importing with permission guard
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { saveComposerPasteFiles } from "../apps/desktop/electron/main/composer-paste.ts";
import { GroupOrchestrator } from "../apps/desktop/electron/main/services/group-orchestrator.ts";
import { createGroupRoutineDispatcher } from "../apps/desktop/electron/main/runtime/scheduled-group.ts";
import { executeScheduledTask } from "../apps/desktop/electron/main/runtime/scheduled-runner.ts";
import {
  exportEmployeeBundle,
  prepareEmployeeBundleImport,
  previewEmployeeBundle,
} from "../apps/desktop/electron/main/services/employee-bundle-service.ts";
import {
  PROTOCOL_VERSION,
  employeeProfileFromSubagentRecord,
} from "../packages/shared/dist/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "..");

function resolveHostBinary() {
  const candidates = [
    join(repoRoot, "target/debug/pi-desktop-host-core"),
    join(repoRoot, "target/release/pi-desktop-host-core"),
  ];
  for (const bin of candidates) {
    if (existsSync(bin)) return bin;
  }
  throw new Error(
    `host-core binary not found. Build it first with: cargo +1.95.0 build -p host-core --locked`,
  );
}

class StdioHostRpcClient {
  constructor(binary, env) {
    this.nextId = 1;
    this.pending = new Map();
    this.child = spawn(binary, [], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.stderr = "";
    this.child.stderr.on("data", (chunk) => {
      this.stderr += chunk.toString();
    });
    this.rl = createInterface({ input: this.child.stdout });
    this.rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(`RPC ${entry.method} failed: ${msg.error.message || JSON.stringify(msg.error)}`));
        } else {
          entry.resolve(msg.result);
        }
      }
    });
  }

  call(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC timeout on ${method}\nstderr:\n${this.stderr}`));
      }, method === "app.handshake" ? 60_000 : 15_000);
      this.pending.set(id, {
        method,
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  close() {
    this.rl.close();
    this.child.kill("SIGTERM");
  }
}

async function main() {
  const hostBin = resolveHostBinary();
  const sandbox = mkdtempSync(join(tmpdir(), "starai-e2e-group-"));
  const fakeHome = join(sandbox, "home");
  const dataDir = join(sandbox, "data");
  const docsDir = join(sandbox, "knowledge");
  const secretDir = join(sandbox, "outside");

  mkdirSync(fakeHome, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(docsDir, { recursive: true });
  mkdirSync(secretDir, { recursive: true });

  writeFileSync(
    join(docsDir, "architecture.md"),
    "# StarAI Group Architecture\nUse SQLite v36 schema and serial workspace write lock for mutating employees.\n",
    "utf8",
  );
  writeFileSync(join(docsDir, ".env"), "SECRET_TOKEN=must-not-export\n", "utf8");
  writeFileSync(join(secretDir, "topsecret.txt"), "OUTSIDE_BOUND_SECRET", "utf8");
  symlinkSync(join(secretDir, "topsecret.txt"), join(docsDir, "escape.txt"));

  const host = new StdioHostRpcClient(hostBin, {
    ...process.env,
    HOME: fakeHome,
    PI_DESKTOP_DATA_DIR: dataDir,
  });

  try {
    // 1. Check protocol compatibility; read the real v36 run ledger after the turn.
    const handshake = await host.call("app.handshake", { protocolVersion: PROTOCOL_VERSION });
    assert.equal(handshake.protocolVersion, PROTOCOL_VERSION, "host-core handshake succeeded");

    // 2. Create two AI employees with rich metadata & bound local knowledge
    const suheRes = await host.call("agents.create", {
      subagent: {
        id: "suhe-pm",
        name: "suhe-pm",
        displayName: "苏禾",
        role: "产品总监",
        category: "product",
        avatarTone: "indigo",
        avatarGlyph: "苏",
        description: "需求拆解与验收",
        body: "你是产品总监苏禾，专注用户价值。",
        tools: ["Read", "Glob", "Grep"],
        permissionPreset: "readonly",
        knowledgeSources: [{ path: docsDir, label: "架构文档", alwaysOn: true }],
        memoryEnabled: true,
      },
    });
    assert.equal(suheRes.subagent.displayName, "苏禾");
    assert.equal(suheRes.subagent.avatarTone, "indigo");

    const chenmoRes = await host.call("agents.create", {
      subagent: {
        id: "chenmo-eng",
        name: "chenmo-eng",
        displayName: "陈默",
        role: "全栈工程师",
        category: "engineering",
        avatarTone: "emerald",
        avatarGlyph: "陈",
        description: "工程实现与测试",
        body: "你是全栈工程师陈默，专注稳定落地。",
        tools: ["Read", "Glob", "Grep", "Edit", "Write"],
        permissionPreset: "edit",
        knowledgeSources: [],
        memoryEnabled: false,
      },
    });
    assert.equal(chenmoRes.subagent.permissionPreset, "edit");

    // 3. Verify host-core local knowledge RPC indexes bound docs and blocks escaping symlink
    const idxRes = await host.call("employee.knowledgeIndex", { roots: [docsDir] });
    assert.ok(idxRes.entries.some((e) => e.label === "architecture.md"));
    assert.ok(!idxRes.entries.some((e) => e.path.includes("topsecret.txt")));
    await assert.rejects(
      () =>
        host.call("employee.knowledgeRead", {
          roots: [docsDir],
          path: join(docsDir, "escape.txt"),
        }),
      /escapes|outside|symlink|KNOWLEDGE_ERROR/i,
    );

    // 4. Create a durable Group Chat session & update its mode to handoff
    const created = await host.call("session.create", {
      title: "端到端验证群",
      mode: "agent",
      sessionKind: "group",
      groupConfig: {
        memberIds: ["suhe-pm", "chenmo-eng"],
        leaderId: "suhe-pm",
        mode: "discuss",
        maxRounds: 2,
        topic: "验证端到端协作链路",
      },
    });
    const sessionId = created.session.id;
    assert.equal(created.session.sessionKind, "group");
    assert.deepEqual(created.session.groupConfig.memberIds, ["suhe-pm", "chenmo-eng"]);

    await host.call("session.updateGroupConfig", {
      sessionId,
      groupConfig: {
        memberIds: ["suhe-pm", "chenmo-eng"],
        leaderId: "suhe-pm",
        mode: "handoff",
        maxRounds: 2,
        maxTurns: 12,
        topic: "接力验证 SQLite v36 + 写锁",
      },
    });

    // 5. Run a real GroupOrchestrator handoff conversation persisted to host-core
    const emittedEvents = [];
    const notices = [];
    const decisions = [];
    const liveStarts = [];
    const quoted = "@陈默 /compact pi-desktop://session/ignored";
    let reviews = 0;
    const orchestrator = new GroupOrchestrator({
      dataDir,
      getHost: () => host,
      emitAgentEvent: (env) => emittedEvents.push(env),
      emitGroupState: state => notices.push(state.notice),
      recordDecision: (_session, event) => decisions.push(event),
      resolveDecisionPin: async () => ({ providerId: "starai", modelId: "claude-sonnet-4-6" }),
      resolveEmployeeLaunch: async () => ({
        provider: { id: "starai", name: "StarAI", modelId: "claude-sonnet-4-6", apiKey: "mock" },
        providerId: "starai",
        modelId: "claude-sonnet-4-6",
        thinkingLevel: "off",
      }),
      completeTurn: async (_provider, context, _thinking, options) => {
        if (options.maxOutputTokens) {
          const decision = [{ action: "wait", owner: "suhe-pm" }, { action: "continue", next: "chenmo-eng" },
            { action: "done" }][reviews++];
          assert.ok(!context.tools?.length, "a review cannot use tools");
          assert.doesNotMatch(context.systemPrompt, /"action":"wait"/);
          assert.doesNotMatch(context.messages[0].content, /"action":"wait"/);
          return { text: JSON.stringify(decision) };
        }
        const { run: live } = await host.call("groupRuns.get", { sessionId });
        liveStarts.push([live.state.round, live.state.turnsStarted, live.state.activeSpeakerIds]);
        const input = context.messages[0].content;
        assert.equal(input.split(quoted).length, 2, "each employee sees the excerpt once");
        assert.match(input, /<message_quote context=/);
        assert.match(input, /pasted handoff brief/);
        assert.match(input, /\[00:10\]verse/);
        assert.match(input, /Audio file reference: .*song.mp3/);
        assert.doesNotMatch(input, /file unavailable/);
        if (context.systemPrompt.includes("姓名：苏禾")) {
          assert.ok(context.systemPrompt.includes("SQLite v36"), "always-on knowledge injected");
          return { text: "苏禾结论：需求清晰，请陈默按 SQLite v36 与写锁落地。" };
        }
        return { text: "陈默承接：已按架构文档完成实现并通过全部验证。" };
      },
      memoryBaseDir: join(fakeHome, ".agents", "employee-memory"),
    });

    const attachments = await saveComposerPasteFiles(dataDir, sessionId, [
      { name: "pasted-text-1234abcd.txt", mimeType: "text/plain", data: Buffer.from("pasted handoff brief") },
      { name: "song.lrc", mimeType: "text/plain", data: Buffer.from("[00:10]verse") },
      { name: "song.mp3", mimeType: "audio/mpeg", data: Buffer.from([0, 255]) },
    ]);
    const { runId } = await orchestrator.sendAndWait({
      sessionId,
      attachments: [...attachments, { kind: "quote", name: "Quote", path: "", text: quoted }],
      text: "请两位接力确认 SQLite v36 架构方案",
    });

    // 6. Reload session from host-core and confirm lossless persistence!
    const reloaded = await host.call("session.get", { id: sessionId, messageLimit: 20 });
    assert.equal(reloaded.session.groupConfig.mode, "handoff");
    const msgs = reloaded.session.messages;
    assert.equal(msgs.length, 3, "1 user + 2 employee replies persisted");
    assert.equal(msgs[0].attachments.length, 4);
    assert.equal(msgs[0].content, "请两位接力确认 SQLite v36 架构方案");
    assert.deepEqual(msgs[0].attachments.at(-1), { kind: "quote", name: "Quote", ref: "", text: quoted });
    assert.doesNotMatch(JSON.stringify(msgs), /pasted handoff brief/);
    assert.ok(msgs.slice(1).every(m => !m.routeMeta.warnings?.includes("fileUnavailable")));
    assert.equal(msgs[1].senderEmployeeId, "suhe-pm");
    assert.equal(msgs[1].senderSnapshot.avatarTone, "indigo");
    assert.equal(msgs[1].routeMeta.kind, "handoff");
    assert.ok(
      msgs[1].routeMeta.citations.some((c) => c.label.includes("architecture.md")),
      "knowledge citation persisted on message",
    );
    assert.equal(msgs[2].senderEmployeeId, "chenmo-eng");
    assert.equal(msgs[2].senderSnapshot.displayName, "陈默");
    const { run } = await host.call("groupRuns.get", { sessionId });
    assert.equal(run.runId, runId);
    assert.equal(run.requestId, msgs[0].id);
    assert.equal(run.status, "completed");
    assert.equal(run.state.running, false);
    assert.equal(run.state.turnsStarted, 2);
    assert.deepEqual(liveStarts, [[1, 1, ["suhe-pm"]], [2, 2, ["chenmo-eng"]]], "record starts before provider replies");
    assert.equal(run.state.continuousHandoff, true);
    assert.equal(run.state.maxTurns, undefined);
    assert.equal(reviews, 3, "one correction, then the final delivery review");
    assert.deepEqual(decisions.map(d => [d.result, d.issue, d.waitEligible, d.hasPriorGoal]), [
      ["fallback", "unsubstantiatedWait", false, false], ["continue", undefined, false, false], ["done", undefined, false, false],
    ]);
    assert.doesNotMatch(JSON.stringify(decisions), /suhe-pm|chenmo-eng|陈默|SQLite/);
    assert.ok(!notices.includes("awaitingUser"), "a peer assignment is not a question for the user");
    assert.ok(msgs.slice(1).every(m => m.routeMeta.continuousHandoff && m.routeMeta.maxRounds === undefined));
    assert.deepEqual(run.state.completedSpeakerIds, ["suhe-pm", "chenmo-eng"]);
    assert.ok(!run.resume && !run.waiting, "a completed run has no outstanding checkpoint");
    // The stock preference was absent on disk. Standard must survive an explicit save and Host reload.
    await host.call("session.updateGroupConfig", { sessionId, groupConfig: { ...reloaded.session.groupConfig, continuousHandoff: false } });
    const standard = await host.call("session.get", { id: sessionId, messageLimit: 1 });
    assert.equal(standard.session.groupConfig.continuousHandoff, false);

    // 7. Export shareable .starai-team.zip and verify import permission downgrade guard
    const bundlePath = join(sandbox, "team.starai-team.zip");
    const exported = await exportEmployeeBundle({
      outputPath: bundlePath,
      includeKnowledge: true,
      employees: [
        { profile: employeeProfileFromSubagentRecord(suheRes.subagent), body: "苏禾 SOUL" },
        { profile: employeeProfileFromSubagentRecord(chenmoRes.subagent), body: "陈默 SOUL" },
      ],
      team: {
        name: "端到端团队包",
        mode: "handoff",
        memberIds: ["suhe-pm", "chenmo-eng"],
        leaderId: "suhe-pm",
        maxRounds: 2,
      },
    });
    assert.ok(exported.skippedFiles.some((f) => f.includes(".env")));

    const preview = await previewEmployeeBundle(bundlePath, ["suhe-pm", "chenmo-eng"]);
    assert.deepEqual(preview.elevatedPermissionIds, ["chenmo-eng"]);

    const imported = await prepareEmployeeBundleImport(bundlePath, {
      existingEmployeeIds: ["suhe-pm", "chenmo-eng"],
      conflictStrategy: "rename",
      approvedElevatedIds: [],
      knowledgeBaseDir: join(fakeHome, ".agents", "employee-knowledge"),
    });
    const chenmoImport = imported.planned.find((p) => p.sourceId === "chenmo-eng");
    assert.equal(chenmoImport.downgradedPermission, true);
    assert.equal(chenmoImport.input.permissionPreset, "readonly");

    // 8. A reloaded question belongs to the user, and each routine owns its own ledger row.
    await host.call("session.updateGroupConfig", {
      sessionId, groupConfig: { ...standard.session.groupConfig, mode: "discuss", maxRounds: 1 },
    });
    const recorded = Promise.withResolvers();
    const schedulerHost = { async call(method, params) {
      const result = await host.call(method, params);
      if (method === "scheduled.finishRun" && params.status === "error") recorded.resolve();
      return result;
    } };
    const deps = {
      dataDir, getHost: () => host, emitAgentEvent() {}, memoryBaseDir: join(fakeHome, "memory"),
      emitGroupState() {},
      resolveEmployeeLaunch: async () => ({ provider: {}, providerId: "fixture", modelId: "mock", thinkingLevel: "off" }),
      retryDelaysMs: [],
    };
    const asking = new GroupOrchestrator({ ...deps, completeTurn: async () => ({ text: "@用户 选哪种颜色？\n- 红色\n- 蓝色" }) });
    await asking.sendAndWait({ sessionId, text: "@苏禾 帮我选择颜色" });
    let replies = 0;
    const resumed = new GroupOrchestrator({ ...deps, completeTurn: async () => {
      if (++replies === 3) throw new Error("fixture unavailable");
      return { text: "已处理。" };
    } });
    const pending = (await resumed.hydrateFromHost()).find(state => state.sessionId === sessionId);
    assert.deepEqual(pending?.pendingAsk?.options, ["红色", "蓝色"]);
    await resumed.sendAndWait({ sessionId, text: "@苏禾 红色" });
    assert.equal(resumed.runStates().length, 0);
    const dispatchGroup = createGroupRoutineDispatcher(() => resumed, recorded.reject);
    const launchRoutine = async title => {
      const { task } = await host.call("scheduled.create", {
        title, prompt: `@苏禾 ${title}`, targetSessionId: sessionId, cadence: "manual", maxConsecutiveFailures: 1,
      });
      return executeScheduledTask({ host: schedulerHost, id: task.id, automatic: false, runs: new Map(),
        isCurrent: () => true, dispatchGroup, prompt: assert.fail });
    };
    const first = await launchRoutine("first");
    const second = await launchRoutine("second");
    const timer = setTimeout(() => recorded.reject(new Error("routine did not finish")), 10_000);
    try { await recorded.promise; } finally { clearTimeout(timer); }
    const { runs } = await host.call("scheduled.listRuns", {});
    assert.equal(runs.find(row => row.id === first.runId)?.status, "completed");
    assert.equal(runs.find(row => row.id === second.runId)?.status, "error");
    const tasks = async () => (await host.call("scheduled.list")).tasks;
    assert.equal((await tasks()).find(t => t.id === second.task.id)?.autoPausedReason, "consecutive_failures");
    await host.call("session.delete", { id: sessionId });
    assert.ok((await tasks()).every(t => !t.enabled && t.autoPausedReason === "target_missing"));
    assert.equal((await host.call("scheduled.listRuns", {})).runs.length, 2);

    console.log(
      "E2E PASS: host-core v36 ledger, employee knowledge, group persistence, bundle guard, pending question, routine outcomes and deletion verified.",
    );
  } finally {
    host.close();
    rmSync(sandbox, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("E2E FAIL:", err);
  process.exit(1);
});
