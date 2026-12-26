import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EMPLOYEE_STARTER_PRESETS, PREVIOUS_EMPLOYEE_STARTER_PRESETS, asksGroupUser, formatPromptPathText } from "@pi-desktop/shared";
import { completeOneShot, genericModelConfig, modelConfigWithBinding } from "@pi-desktop/agent-runtime";
import { createFauxCore, fauxAssistantMessage, normalizeContext } from "@earendil-works/pi-ai";
import { referenceComposerFiles } from "../electron/main/composer-file-references.ts";
import { readComposerPasteText, saveComposerPasteFiles } from "../electron/main/composer-paste.ts";

import { getEmployeeMemory } from "../electron/main/services/employee-knowledge-service.ts";
import { boundedGroupContext, contextCost, inputBudget, routerContext } from "../electron/main/services/group-context.ts";
import {
  GroupOrchestrator,
  groupAffinitySessionId,
  isRetriableGroupTurnError,
} from "../electron/main/services/group-orchestrator.ts";
import { GROUP_REPETITION_SIMILARITY, replySimilarity } from "../electron/main/services/group-repetition.ts";
import { parseRouterJsonResponse } from "../electron/main/services/group-router.ts";

function makeSubagent(overrides) {
  return {
    id: overrides.id,
    name: overrides.id,
    displayName: overrides.displayName,
    role: overrides.role ?? "专家",
    category: overrides.category ?? "general",
    avatarTone: overrides.avatarTone ?? "indigo",
    avatarGlyph: overrides.avatarGlyph ?? overrides.displayName[0],
    description: overrides.description ?? "测试员工",
    tools: overrides.tools ?? ["Read", "Grep", "Glob"],
    permissionPreset: overrides.permissionPreset ?? "readonly",
    model: overrides.model,
    thinkingLevel: overrides.thinkingLevel,
    knowledgeSources: overrides.knowledgeSources ?? [],
    memoryEnabled: overrides.memoryEnabled ?? false,
    enabled: true,
    scope: "all",
    path: `/tmp/${overrides.id}.md`,
    updatedAt: new Date().toISOString(),
  };
}

function makeMockHarness({
  mode = "discuss",
  maxRounds = 4,
  preferences = {},
  members,
  mutedIds = [],
  completeTurn,
  memoryBaseDir,
  dataDir,
  modelFor = () => undefined,
  projectPath, read, referenced, resolveLaunch, searchGroup, resolveDecisionPin, recordDecision,
  retryDelaysMs = [],
}) {
  const persisted = [];
  const events = [];
  const states = [];
  const truncateCalls = [];
  const subagentsById = new Map(members.map((m) => [m.record.id, m]));

  const session = {
    projectPath,
    id: "sess-group-1",
    title: "产品研发铁三角",
    mode: "agent",
    sessionKind: "group",
    groupConfig: {
      memberIds: members.map((m) => m.record.id),
      leaderId: members[0].record.id,
      mode,
      maxRounds,
      // Pin ordinary-schedule fixtures. The default-policy cases omit this flag explicitly.
      ...(mode === "handoff" ? { continuousHandoff: false } : {}),
      mutedIds,
      topic: "评审 AI 员工与群聊上线方案",
      ...preferences,
    },
    messages: persisted,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const host = {
    async call(method, params) {
      if (method === "search.group") return { hits: await searchGroup?.(params) ?? [] };
      if (method === "tools.execute") return read?.(params);
      if (method === "session.get" && params.id !== session.id) return { session: referenced?.[params.id] };
      if (method === "session.get") return { session: { ...session, messages: [...persisted] } };
      if (method === "session.replaceAssistantMessage") {
        const index = persisted.findIndex(message => message.id === params.message.id);
        if (index < 0) return { replaced: false };
        persisted[index] = params.message;
        return { replaced: true };
      }
      if (method === "session.appendMessage") {
        persisted.push(params.message);
        return { ok: true };
      }
      if (method === "session.truncateFrom") {
        truncateCalls.push(params);
        const idx = persisted.findIndex((m) => m.id === params.fromMessageId);
        if (idx >= 0) persisted.splice(idx);
        return {
          ok: true,
          revision: {
            rootUserId: params.fromMessageId,
            revisionCount: 2,
            activeRevision: 2,
          },
        };
      }
      if (method === "agents.read") {
        const entry = subagentsById.get(params.id);
        return entry ? { subagent: entry.record, body: entry.body } : { subagent: null };
      }
      if (method === "employee.knowledgeIndex") return { entries: [] };
      if (method === "employee.knowledgeSearch") return { hits: [] };
      return {};
    },
  };

  const orchestrator = new GroupOrchestrator({
    dataDir,
    getHost: () => host,
    emitAgentEvent: (env) => events.push(env),
    emitGroupState: (st) => states.push(st),
    resolveDecisionPin, recordDecision,
    resolveEmployeeLaunch: resolveLaunch ?? (async ({ overridePin, employee }) => ({
      provider: { id: overridePin?.providerId ?? "starai", name: "StarAI", modelId: overridePin?.modelId ?? "claude-sonnet-4-6", apiKey: "test",
        modelConfig: modelFor(employee?.id) },
      providerId: overridePin?.providerId ?? "starai",
      modelId: overridePin?.modelId ?? "claude-sonnet-4-6",
      thinkingLevel: "off",
    })),
    completeTurn,
    retryDelaysMs,
    ...(memoryBaseDir ? { memoryBaseDir } : {}),
  });

  return { orchestrator, persisted, events, states, truncateCalls, session };
}

test("bounded group input keeps the latest request, shared note and transcript", async () => {
  const h = discussion({ preferences: { contextBudget: 12000, groupMemory: "Use ocean blue" } });
  for (let i = 0; i < 60; i++) h.persisted.push({ id: `old-${i}`, role: "user", content: "历史".repeat(2000), status: "complete" });
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: "@林澈 review final palette" });
  assert.equal(h.calls.length, 1);
  const request = JSON.stringify(h.calls[0]);
  assert.ok(contextCost(h.calls[0]) <= 12000);
  assert.ok(request.length < 30000, `request grew to ${request.length}`);
  assert.match(request, /review final palette/);
  assert.match(request, /Use ocean blue/);
  assert.equal(h.persisted[0].content.length, 4000);
});

test("a request too large for this member fails before completion instead of truncating", async () => {
  const h = discussion({ modelFor: () => ({ input: ["text"], contextWindow: 4096 }) });
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: `@林澈 ${"文".repeat(9000)}` });
  assert.equal(h.calls.length, 0);
  assert.equal(h.persisted.at(-1).routeMeta.failure, "inputLimit");
});

test("explicit @mention bypasses router and only dispatches targeted employee", async () => {
  const seenPrompts = [];
  const members = [
    { record: makeSubagent({ id: "suhe-pm", displayName: "苏禾", role: "产品总监" }), body: "关注需求边界。" },
    { record: makeSubagent({ id: "luming-arch", displayName: "陆鸣", role: "系统架构师", avatarTone: "cyan" }), body: "关注并发安全。" },
  ];

  const { orchestrator, persisted } = makeMockHarness({
    mode: "discuss",
    members,
    completeTurn: async (_provider, context) => {
      seenPrompts.push(context.systemPrompt);
      return { text: "这是架构师陆鸣的回复：建议写操作加串行锁。" };
    },
  });

  await orchestrator.sendAndWait({
    sessionId: "sess-group-1",
    text: "@陆鸣 请评估写锁并发风险",
  });

  // 1 user message + 1 assistant reply (router was NOT called!)
  assert.equal(seenPrompts.length, 1);
  assert.ok(seenPrompts[0].includes("陆鸣"));
  assert.equal(persisted.length, 2);
  assert.equal(persisted[1].senderEmployeeId, "luming-arch");
  assert.equal(persisted[1].routeMeta.kind, "mention");
});

test("mixed attachments alone deliver a pasted brief, lyrics and an audio reference throughout handoff", async t => {
  const { dataDir } = screenshot(t);
  const projectPath = join(dataDir, "project");
  mkdirSync(projectPath);
  const paths = ["测试 歌曲.lrc", "测试 歌曲.MP3"].map(name => join(projectPath, name));
  writeFileSync(paths[0], "[00:10]verse");
  writeFileSync(paths[1], Buffer.from([0, 255]));
  const [brief] = await saveComposerPasteFiles(dataDir, groupId, [{
    name: "pasted-text-1234abcd.txt", mimeType: "text/plain", data: Buffer.from("请制作像素风MV。".repeat(400) + "片尾留白"),
  }]);
  const attachments = [brief, ...await referenceComposerFiles(dataDir, groupId, projectPath, paths)];
  const reads = [];
  const h = discussion({ mode: "handoff", dataDir, projectPath, read: req => {
    reads.push(req.args.path);
    return req.args.path.endsWith(".lrc") ? { ok: true, content: { content: "[00:10]verse" } } : { ok: false };
  } });
  await h.orchestrator.sendAndWait({ sessionId: groupId, attachments,
    text: attachments.map(file => formatPromptPathText(file.path)).join(" ") });
  assert.ok(h.calls.length >= 2);
  for (const ctx of h.calls) {
    const content = ctx.messages[0].content;
    assert.match(content, /请制作像素风MV。.*片尾留白/);
    assert.match(content, /\[00:10\]verse/);
    assert.match(content, /Audio file reference/);
    assert.ok(content.includes(attachments[2].path));
    assert.doesNotMatch(content, /file unavailable|content not supplied/);
  }
  assert.deepEqual(reads, [attachments[1].path]);
  assert.ok(h.persisted.slice(1).every(m => !m.routeMeta.warnings?.includes("fileUnavailable")));
  assert.doesNotMatch(JSON.stringify([h.persisted, h.events]), /片尾留白/);
  const retry = async () => {
    await h.orchestrator.regenerate({ sessionId: groupId, messageId: h.persisted[1].id });
    await settled(h.orchestrator);
    return h.calls.at(-1).messages[0].content;
  };
  assert.match(await retry(), /Audio file reference/);
  rmSync(paths[1]);
  const missing = await retry();
  assert.match(missing, /片尾留白/);
  assert.match(missing, /file unavailable: .*MP3/);
  assert.doesNotMatch(missing, /Audio file reference/);
});

test("group paste excerpts are bounded and never follow another session or a redirected paste", async t => {
  const { dataDir } = screenshot(t);
  const [brief] = await saveComposerPasteFiles(dataDir, groupId, [{
    name: "brief.txt", mimeType: "text/plain", data: Buffer.from("音".repeat(12000) + "omitted tail"),
  }]);
  const h = discussion({ dataDir });
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: "@陈默", attachments: [brief] });
  const content = h.calls[0].messages[0].content;
  assert.equal(content.match(/音/g).length, 8192);
  assert.doesNotMatch(content, /omitted tail/);
  assert.ok(h.persisted[1].routeMeta.warnings.includes("excerptLimited"));
  assert.equal(await readComposerPasteText(dataDir, "other-session", brief.path, 8192), undefined);
  const other = join(dataDir, "other.txt");
  writeFileSync(other, "not attached");
  rmSync(brief.path);
  symlinkSync(other, brief.path);
  assert.equal(await readComposerPasteText(dataDir, groupId, brief.path, 8192), undefined);
});

test("an existing seven-person MV crew still coordinates LRC and MP3 work through review", async t => {
  const team = { leaderPresetId: "luoyin-mv", memberPresetIds: ["luoyin-mv", "jianglv-sound", "tangli-pixel",
    "guchuan-board", "qifan-motion", "yinxing-video", "luzhou-editor"] };
  const members = team.memberPresetIds.map(id => {
    const p = PREVIOUS_EMPLOYEE_STARTER_PRESETS.find(row => row.id === id);
    return { record: makeSubagent(p), body: p.body };
  });
  const { dataDir } = screenshot(t);
  const paths = ["test song.lrc", "test song.mp3"].map(name => {
    const path = join(dataDir, name);
    writeFileSync(path, name.endsWith(".lrc") ? "[00:10]example" : Buffer.from([0, 255]));
    return path;
  });
  const attachments = await referenceComposerFiles(dataDir, groupId, dataDir, paths);
  const chips = attachments.map(file => formatPromptPathText(file.path)).join(" ");
  for (const mode of ["handoff", "discuss"]) {
    const calls = [];
    const h = makeMockHarness({ mode, members, dataDir, projectPath: dataDir, maxRounds: 5,
      read: req => req.args.path.endsWith(".lrc") ? { ok: true, content: { content: "[00:10]example" } } : { ok: false },
      completeTurn: async (_p, ctx) => { calls.push(ctx); return { text: `contribution-${calls.length}` }; },
    });
    await h.orchestrator.sendAndWait({ sessionId: groupId, attachments,
      mentionedEmployeeIds: mode === "handoff" ? [team.leaderPresetId] : undefined,
      text: `${chips} @洛音 你来统筹调度吧，直到完成这个mv的mp4文件  生成的文件放在mp3同级文件夹中` });
    assert.ok(h.persisted[0].attachments.every(file => file.inlinePath));
    const replies = h.persisted.slice(1);
    assert.deepEqual(replies.map(m => m.senderEmployeeId), [...team.memberPresetIds, team.leaderPresetId], mode);
    assert.equal(calls.length, 8);
    assert.deepEqual(replies.map(m => m.routeMeta.round), mode === "handoff" ? [1, 2, 3, 4, 5, 6, 7, 8] : [1, 2, 2, 3, 3, 4, 4, 5]);
    assert.equal(h.states.at(-1).turnsStarted, 8);
    assert.equal(h.states.at(-1).completedSpeakerIds.length, 7);
    assert.equal(h.states.at(-1).running, false);
    assert.equal(replies.at(-1).routeMeta.kind, "summary");
    assert.equal(replies.at(-1).routeMeta.round, mode === "handoff" ? 8 : 5);
    assert.ok(replies.every(m => !m.routeMeta.warnings?.includes("fileUnavailable")));
    assert.ok(calls.every(ctx => JSON.stringify(ctx.messages).includes("Audio file reference")));
    assert.ok(calls.every(ctx => JSON.stringify(ctx.messages).includes("[00:10]example")));
    assert.match(JSON.stringify(calls[1].messages), /contribution-1/);
    assert.match(JSON.stringify(calls.at(-1).messages), /contribution-7/);
    assert.match(calls.at(-1).systemPrompt, /no tools/i);
    assert.match(calls.at(-1).systemPrompt, /never claim a file/i);
  }
});

test("coordination is opt-in, starts with the named member and respects policy and budgets", async () => {
  const h = discussion({ mutedIds: ["member-2"] });
  assert.deepEqual(await h.send("@林澈 请你统筹团队完成设计"), ["member-1", "member-0", "member-1"]);
  assert.doesNotMatch(h.calls[0].systemPrompt, /陆鸣/);
  for (const prompt of ["@林澈 介绍一下统筹调度的含义", "@林澈 你来统筹调度，但只需要你回复", "@林澈 不要统筹调度",
    "@林澈 你来统筹调度 @不存在", "@林澈 请解释‘你来统筹调度’", "@林澈 统筹调度 是什么意思？",
    "@林澈 你来统筹调度，其他人不用回复", "@林澈 统筹团队是什么意思？", "@林澈 你来统筹调度，但先别安排任何人",
    "@林澈 你来统筹调度，先不执行", "@林澈 你来统筹调度 @{missing}", "@林澈 lead the team means what?",
    "@林澈 coordinate the team but do not involve anyone else", "@林澈 你來統籌調度，但不要叫其他人參與"]) {
    assert.deepEqual(await h.send(prompt), ["member-1"], prompt);
  }
  assert.deepEqual(await h.send("@陆鸣 你来统筹调度"), []);
  assert.deepEqual(await h.send("@林澈 @陈默 你来统筹调度"), ["member-1", "member-0"]);
  const request = "@林澈 你来统筹调度";
  assert.deepEqual(await discussion({ preferences: { replyPolicy: "mentions" } }).send(request), ["member-1"]);
  assert.deepEqual(await discussion({ maxRounds: 1 }).send(request), ["member-1"]);
  const short = discussion({ preferences: { maxTurns: 2 } });
  assert.deepEqual(await short.send(request), ["member-1", "member-0"]);
  assert.equal(short.states.at(-1).notice, "turnLimit");
  assert.deepEqual(short.states.at(-1).skippedSpeakerIds, ["member-2"]);
  assert.doesNotMatch(short.calls[0].systemPrompt, /陆鸣/);
  assert.deepEqual(await discussion({ mode: "handoff", preferences: { maxTurns: 3 } }).send(request), ["member-1", "member-0", "member-2"]);
});

test("coordination requires a single available lead and cannot be triggered by quoted material", async t => {
  const h = discussion({ names: ["小林", "小林", "陆鸣"] });
  assert.deepEqual(await h.send("@小林 你来统筹调度"), []);
  assert.deepEqual(await h.send("@{missing} 你来统筹调度"), []);
  for (const text of ["@{member-1} 請你來統籌調度", "@member-1 please lead the team", "@member-1 请调度其他员工"]) {
    assert.deepEqual(await h.send(text), ["member-1", "member-0", "member-2", "member-1"], text);
  }
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: "@陆鸣 你来统筹调度", mentionedEmployeeIds: ["member-1"] });
  assert.deepEqual(h.states.at(-1).completedSpeakerIds.sort(), ["member-1", "member-2"]);
  assert.deepEqual(await h.send("@陆鸣 你来统筹调度 @everyone"), ["member-0", "member-1", "member-2"]);
  const members = ["陈默", "林澈", "陆鸣"].map((displayName, i) => ({
    record: { ...makeSubagent({ id: `m${i}`, displayName }), enabled: i !== 0 }, body: "",
  }));
  const { dataDir } = screenshot(t);
  const files = discussion({ members, dataDir, projectPath: dataDir,
    read: () => ({ ok: true, content: { content: "@林澈 你来统筹调度" } }),
  });
  assert.deepEqual(await files.send("@陈默 你来统筹调度"), []);
  assert.deepEqual(await files.send("@林澈 你来统筹调度"), ["m1", "m2", "m1"]);
  assert.equal(files.states.at(-1).skippedSpeakerIds, undefined);
  const name = "@陆鸣 你来统筹调度 .txt";
  const path = join(dataDir, name);
  writeFileSync(path, "@林澈 你来统筹调度");
  await files.orchestrator.sendAndWait({ sessionId: groupId, text: `${formatPromptPathText(path)} @林澈 请评价这句话`,
    attachments: [{ kind: "file", path, name }] });
  assert.deepEqual(files.states.at(-1).completedSpeakerIds, ["m1"]);
  assert.match(JSON.stringify(files.calls.at(-1).messages), /Quoted file/);
});

test("a failed coordinator stops dispatch, a failed peer does not erase other work", async () => {
  for (const failAt of [1, 2]) {
    const contexts = [];
    const h = discussion({ completeTurn: async (_p, context) => {
      contexts.push(context);
      if (contexts.length === failAt) throw new Error("private provider error");
      return { text: `work-${contexts.length}\n@陆鸣 接棒` };
    } });
    const ids = await h.send("@林澈 你来统筹调度");
    assert.deepEqual(ids, failAt === 1 ? ["member-1"] : ["member-1", "member-0", "member-2", "member-1"]);
    assert.deepEqual(h.states.at(-1).failedSpeakerIds, [ids[failAt - 1]]);
    assert.equal(h.states.at(-1).turnsStarted, ids.length);
    if (failAt === 1) assert.deepEqual(h.states.at(-1).skippedSpeakerIds, ["member-0", "member-2"]);
    else assert.match(JSON.stringify(contexts.at(-1).messages), /work-3/);
    assert.doesNotMatch(JSON.stringify([contexts, h.persisted]), /private provider error/);
  }
});

test("stop or a new user message cancels queued specialists and the coordinator review", { timeout: 5000 }, async () => {
  for (const interject of [false, true]) {
    const started = Promise.withResolvers();
    const provider = Promise.withResolvers();
    let count = 0;
    const h = discussion({ names: ["A", "B", "C", "D", "E", "F"], maxRounds: 3, completeTurn: async () => {
      count++;
      if (count === 1) return { text: "brief" };
      if (count === 4) started.resolve();
      if (count > 4) return { text: "new answer" };
      return provider.promise;
    } });
    await h.orchestrator.send({ sessionId: groupId, text: "@A coordinate the team" });
    await started.promise;
    assert.equal(h.states.at(-1).activeSpeakerIds.length, 3);
    assert.deepEqual(h.states.at(-1).queuedSpeakerIds, ["member-4", "member-5"]);
    if (interject) assert.deepEqual(await h.send("@F new question"), ["member-5"]);
    else assert.equal(h.orchestrator.stop(groupId), true);
    provider.resolve({ text: "obsolete response" });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(count, interject ? 5 : 4);
    assert.deepEqual(h.persisted.filter(m => m.role === "assistant").map(m => m.content), interject ? ["brief", "new answer"] : ["brief"]);
    assert.equal(h.states.at(-1).notice, interject ? undefined : "stopped");
    assert.equal(h.states.at(-1).running, false);
    assert.deepEqual(h.states.at(-1).queuedSpeakerIds, []);
    assert.equal(h.orchestrator.isRunning(groupId), false);
  }
});

test("handoff reports the missing peer without provider data; the next request starts clean", async () => {
  const calls = [];
  const h = discussion({ mode: "handoff", preferences: { maxTurns: 2 },
    completeTurn: async (_provider, context) => {
      calls.push(JSON.stringify(context.messages));
      if (calls.length === 1) throw Object.assign(new Error("private diagnostic"), { errorCode: "GROUP_OUTPUT_LIMIT" });
      return { text: "Checked the workspace." };
    },
  });
  await h.send("Please plan the feature");
  assert.equal(h.persisted[1].routeMeta.failure, "outputLimit");
  assert.match(calls[1], /Missing peer replies/);
  assert.match(calls[1], /member-0/);
  assert.doesNotMatch(calls[1], /private diagnostic/);
  await h.send("@林澈 new task");
  assert.doesNotMatch(calls.at(-1), /Missing peer replies/);
});

test("handoff mode runs sequentially, projects peer turns as user, and respects the turn budget", async () => {
  const calls = [];
  const members = [
    { record: makeSubagent({ id: "suhe-pm", displayName: "苏禾", role: "产品总监" }), body: "拆解需求。" },
    { record: makeSubagent({ id: "luming-arch", displayName: "陆鸣", role: "架构师" }), body: "设计架构。" },
    { record: makeSubagent({ id: "chenmo-eng", displayName: "陈默", role: "工程师" }), body: "落地代码。" },
  ];

  const { orchestrator, persisted } = makeMockHarness({
    mode: "handoff",
    preferences: { maxTurns: 2 },
    members,
    completeTurn: async (_provider, context) => {
      calls.push({ system: context.systemPrompt, messages: context.messages });
      if (context.systemPrompt.includes("姓名：苏禾")) {
        return { text: "需求结论：先做 3-tab 员工编辑器。" };
      }
      return { text: "架构承接：SQLite v35 + 主进程编排器。" };
    },
  });

  await orchestrator.sendAndWait({
    sessionId: "sess-group-1",
    text: "请规划员工功能第一期",
  });

  // A two-start budget admits only the first two stages.
  assert.equal(calls.length, 2);
  assert.equal(persisted.length, 3);
  assert.equal(persisted[1].senderEmployeeId, "suhe-pm");
  assert.equal(persisted[2].senderEmployeeId, "luming-arch");

  // Luming must see Suhe's reply projected as a user turn with [苏禾 · 产品总监] prefix!
  const lumingUserMsg = calls[1].messages.map((m) => `${m.role}:${m.content}`).join("\n");
  assert.ok(lumingUserMsg.includes("[苏禾 · 产品总监]:\n需求结论：先做 3-tab 员工编辑器。"));
});

test("parallel mode isolates sibling errors and lets leader synthesize in round 2", async () => {
  const members = [
    { record: makeSubagent({ id: "suhe-pm", displayName: "苏禾", role: "产品总监" }), body: "产品视角。" },
    { record: makeSubagent({ id: "luming-arch", displayName: "陆鸣", role: "架构师" }), body: "架构视角。" },
  ];

  let lumingCalls = 0;
  const { orchestrator, persisted } = makeMockHarness({
    mode: "parallel",
    maxRounds: 2,
    members,
    completeTurn: async (_provider, context) => {
      if (context.systemPrompt.includes("姓名：陆鸣")) {
        lumingCalls += 1;
        throw new Error("Simulated provider 429 rate limit");
      }
      if (context.systemPrompt.includes("汇总并行方案")) {
        return { text: "最终汇总：采用稳健方案推进。" };
      }
      return { text: "苏禾独立方案：优先保证首屏质感。" };
    },
  });

  await orchestrator.sendAndWait({
    sessionId: "sess-group-1",
    text: "给出两套 UI 方案并收敛",
  });

  assert.equal(lumingCalls, 1);
  const assistantMsgs = persisted.filter((m) => m.role === "assistant");
  assert.equal(assistantMsgs.length, 3);
  const errMsg = assistantMsgs.find((m) => m.senderEmployeeId === "luming-arch");
  assert.equal(errMsg.status, "error");
  assert.equal(errMsg.routeMeta.failure, "failed");
  assert.doesNotMatch(JSON.stringify(errMsg), /Simulated provider/);
  const summaryMsg = assistantMsgs.find((m) => m.routeMeta?.kind === "summary");
  assert.ok(summaryMsg);
  assert.equal(summaryMsg.senderEmployeeId, "suhe-pm");
});

test("employee permissions do not serialize independent tool-free proposals", async () => {
  const members = Array.from({ length: 5 }, (_, i) => ({ record: makeSubagent({
    id: `m${i}`, displayName: `M${i}`, permissionPreset: "full", tools: ["Read", "Write"],
  }), body: "" }));
  const h = discussion({ members });
  assert.equal((await h.send("@everyone hello")).length, 5);
  assert.equal(Math.max(...h.states.map((state) => state.activeSpeakerIds.length)), 3);
});

test("stop() aborts an in-flight group run immediately", async () => {
  const members = [
    { record: makeSubagent({ id: "suhe-pm", displayName: "苏禾", role: "产品总监" }), body: "产品。" },
    { record: makeSubagent({ id: "luming-arch", displayName: "陆鸣", role: "架构师" }), body: "架构。" },
  ];

  let startedResolve;
  const started = new Promise((r) => { startedResolve = r; });

  const { orchestrator, persisted } = makeMockHarness({
    mode: "handoff",
    maxRounds: 2,
    members,
    completeTurn: async (_provider, _context, _thinking, opts) => {
      startedResolve();
      return new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      });
    },
  });

  const sendPromise = orchestrator.send({
    sessionId: "sess-group-1",
    text: "请依次分析",
  });
  await sendPromise;
  await started;
  assert.equal(orchestrator.isRunning("sess-group-1"), true);
  assert.equal(orchestrator.stop("sess-group-1"), true);

  // Wait briefly for cleanup.
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(orchestrator.isRunning("sess-group-1"), false);
  // Only the user message was persisted; aborted reply did not continue to round 2.
  assert.equal(persisted.length, 1);
});

test("group employee auto-iterates isolated memory with zero extra calls and strips memory tags from transcript", async () => {
  const memoryDir = mkdtempSync(join(tmpdir(), "starai-group-mem-"));
  try {
    const members = [
      {
        record: makeSubagent({
          id: "suhe-pm",
          displayName: "苏禾",
          role: "产品总监",
          memoryEnabled: true,
        }),
        body: "你是苏禾。",
      },
      {
        record: makeSubagent({
          id: "luming-arch",
          displayName: "陆鸣",
          role: "架构师",
          memoryEnabled: false,
        }),
        body: "你是陆鸣。",
      },
    ];

    const seenSystemPrompts = [];
    const { orchestrator, persisted } = makeMockHarness({
      mode: "discuss",
      maxRounds: 2,
      members,
      memoryBaseDir: memoryDir,
      completeTurn: async (_provider, context) => {
        seenSystemPrompts.push(context.systemPrompt ?? "");
        if (seenSystemPrompts.length === 1) {
          return {
            text: "收到，后续方案都会先给结论再列风险。\n\n<employee_memory>\n- 用户要求所有评审结论先行，再补充风险项\n</employee_memory>",
          };
        }
        return { text: "已按你偏好的结论先行格式整理完毕。" };
      },
    });

    await orchestrator.sendAndWait({
      sessionId: "sess-group-1",
      text: "@苏禾 以后评审都要结论先行",
    });

    // Tag is stripped from persisted transcript, while MEMORY.md is updated automatically
    const firstReply = persisted.find((m) => m.role === "assistant" && m.senderEmployeeId === "suhe-pm");
    assert.ok(firstReply);
    assert.equal(firstReply.content, "收到，后续方案都会先给结论再列风险。");
    assert.ok(!firstReply.content.includes("<employee_memory>"));

    const savedMemory = getEmployeeMemory("suhe-pm", memoryDir);
    assert.ok(savedMemory.content.includes("用户要求所有评审结论先行，再补充风险项"));

    // Next turn automatically sees the newly persisted memory in systemPrompt
    await orchestrator.sendAndWait({
      sessionId: "sess-group-1",
      text: "@苏禾 再看下这个方案",
    });
    assert.equal(seenSystemPrompts.length, 2);
    assert.ok(seenSystemPrompts[1].includes("用户要求所有评审结论先行，再补充风险项"));
  } finally {
    rmSync(memoryDir, { recursive: true, force: true });
  }
});

test("groupAffinitySessionId isolates employees and router with valid deterministic UUIDs", () => {
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const routerId = groupAffinitySessionId("sess-group-1", "__router__");
  const chenmoId = groupAffinitySessionId("sess-group-1", "chenmo-engineer");
  const lumingId = groupAffinitySessionId("sess-group-1", "luming-architect");
  assert.match(routerId, uuidRe);
  assert.match(chenmoId, uuidRe);
  assert.match(lumingId, uuidRe);
  assert.equal(chenmoId, groupAffinitySessionId("sess-group-1", "chenmo-engineer"));
  assert.notEqual(routerId, chenmoId);
  assert.notEqual(chenmoId, lumingId);
  assert.notEqual(routerId, lumingId);
});

test("executeEmployeeTurn retries transient relay stream errors and isolates session affinity per member", async () => {
  const members = [
    { record: makeSubagent({ id: "chenmo-engineer", displayName: "陈默", role: "全栈工程师" }), body: "你是陈默。" },
    { record: makeSubagent({ id: "luming-architect", displayName: "陆鸣", role: "系统架构师" }), body: "你是陆鸣。" },
  ];

  let chenmoAttempts = 0;
  const seenAffinityIds = new Map();
  const { orchestrator, persisted, events } = makeMockHarness({
    mode: "handoff",
    maxRounds: 2,
    members,
    retryDelaysMs: [1, 1],
    completeTurn: async (_provider, context, _thinking, opts) => {
      const sys = context.systemPrompt ?? "";
      if (sys.includes("你是陈默")) {
        chenmoAttempts += 1;
        seenAffinityIds.set("chenmo", opts?.sessionId);
        if (chenmoAttempts === 1) {
          throw Object.assign(
            new Error("站点出错了，请稍后重试；多次出现请联系管理员。（请求ID：c1ecbee7-6e03-4dca-a77c-ca7819256c50）"),
            { errorCode: "PROVIDER_ERROR", data: { retriable: true } },
          );
        }
        return { text: "陈默已恢复并完成回复。" };
      }
      seenAffinityIds.set("luming", opts?.sessionId);
      return { text: "陆鸣已接力完成。" };
    },
  });

  await orchestrator.sendAndWait({
    sessionId: "sess-group-1",
    text: "你们好",
  });

  assert.equal(chenmoAttempts, 2);
  assert.notEqual(seenAffinityIds.get("chenmo"), seenAffinityIds.get("luming"));
  const chenmoReply = persisted.find((m) => m.senderEmployeeId === "chenmo-engineer");
  assert.equal(chenmoReply?.status, "complete");
  assert.equal(chenmoReply?.content, "陈默已恢复并完成回复。");
  assert.ok(events.some((e) => e.event.type === "agent_end"));

  // Non-retriable errors must not retry.
  assert.equal(
    isRetriableGroupTurnError(
      Object.assign(new Error("invalid api key"), { errorCode: "PROVIDER_UNAUTHORIZED" }),
    ),
    false,
  );
  assert.equal(
    isRetriableGroupTurnError(
      new Error("站点出错了，请稍后重试；多次出现请联系管理员。（请求ID：abc）"),
    ),
    true,
  );
});

test("group send with truncateFromMessageId truncates previous turn and attaches revision metadata", async () => {
  const members = [
    { record: makeSubagent({ id: "chenmo-engineer", displayName: "陈默", role: "全栈工程师" }), body: "你是陈默。" },
    { record: makeSubagent({ id: "luming-architect", displayName: "陆鸣", role: "系统架构师" }), body: "你是陆鸣。" },
  ];

  const { orchestrator, persisted, truncateCalls } = makeMockHarness({
    mode: "discuss",
    maxRounds: 1,
    members,
    completeTurn: async () => ({ text: "重新生成的群回复。" }),
  });

  const first = await orchestrator.sendAndWait({
    sessionId: "sess-group-1",
    text: "@陈默 看看情况",
  });
  assert.equal(persisted.length, 2);

  await orchestrator.sendAndWait({
    sessionId: "sess-group-1",
    text: "@陈默 看看情况",
    truncateFromMessageId: first.userMessageId,
  });

  assert.equal(truncateCalls.length, 1);
  assert.equal(truncateCalls[0].fromMessageId, first.userMessageId);
  assert.equal(persisted.length, 2);
  assert.equal(persisted[0].revisionRootId, first.userMessageId);
  assert.equal(persisted[0].revisionCount, 2);
  assert.equal(persisted[0].activeRevision, 2);
  assert.equal(persisted[1].senderEmployeeId, "chenmo-engineer");
});

const groupId = "sess-group-1";

test("a member streams public summaries separately, resets failed drafts and saves only the accepted summary", async () => {
  let attempts = 0;
  const h = discussion({ names: ["陈默"], retryDelaysMs: [0], completeTurn: async (_p, _c, _t, opts) => {
    if (++attempts === 1) {
      opts.onThinking?.("Discard this draft");
      await waitForUpdate(e => e.deltaThinking === "Discard this draft");
      throw Object.assign(new Error("stream interrupted"), { errorCode: "STREAM_FAILED" });
    }
    await waitForUpdate(e => e.resetThinking);
    opts.onThinking?.('Checking files. {"password":"private-value"}');
    opts.onText?.("Answer");
    await waitForUpdate(e => e.deltaThinking?.includes("Checking files.") && e.deltaText === "Answer");
    opts.onThinking?.("Summary finished.");
    return { text: "Answer" };
  } });
  const waitForUpdate = async predicate => {
    const deadline = Date.now() + 1500;
    while (!h.events.some(({ event }) => event.type === "message_update" && predicate(event))) {
      if (Date.now() >= deadline) assert.fail("Missing member delta");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  await h.send("@陈默 请检查");
  assert.equal(h.persisted[1].content, "Answer");
  assert.equal(h.persisted[1].thinking, "Summary finished.");
  const updates = h.events.map(e => e.event).filter(e => e.type === "message_update");
  assert.ok(updates.some(e => e.resetThinking && !e.deltaThinking));
  assert.ok(updates.every(e => e.message.senderEmployeeId === "member-0"));
  assert.doesNotMatch(JSON.stringify(updates), /private-value/);
});
function discussion({ names = ["陈默", "林澈", "陆鸣"], ...options } = {}) {
  const calls = [];
  const harness = makeMockHarness({
    members: names.map((displayName, index) => ({
      record: makeSubagent({ id: `member-${index}`, displayName, role: ["工程师", "体验设计师", "系统架构师"][index] }),
      body: "",
    })),
    completeTurn: async (_provider, context, _thinking, opts) => {
      calls.push(context);
      return { text: opts.maxOutputTokens ? "invalid router output" : "Hello" };
    },
    ...options,
  });
  return {
    ...harness, calls,
    send: async (text) => {
      const start = harness.persisted.length;
      await harness.orchestrator.sendAndWait({ sessionId: groupId, text });
      return harness.persisted.slice(start + 1).map((msg) => msg.senderEmployeeId);
    },
  };
}

function supervisedHandoff({ decide, respond, ...options }) {
  const reviews = [];
  const h = discussion({ mode: "handoff", names: ["洛音", "江律", "唐粒", "陈默"],
    resolveDecisionPin: async () => ({ providerId: "starai-managed-test", modelId: "deepseek-v4.1-flash" }),
    completeTurn: async (provider, ctx, _thinking, opts) => {
      if (!opts.maxOutputTokens) return respond(ctx, opts);
      reviews.push({ model: provider.modelId, ctx });
      return { text: JSON.stringify(await decide(reviews.length, ctx, opts)) };
    }, ...options });
  return { ...h, reviews };
}

test("Flash reviews peer suggestions and can recover an unfinished directed stage without a baton", async () => {
  const replies = ["Plan: verify timing first.\n@唐粒 接棒", "Timing is blocked on analysis.", "Analysis delivered."];
  const h = supervisedHandoff({ respond: async () => ({ text: replies.shift() }),
    decide: n => [{ action: "continue", next: "member-1" }, { action: "recover", next: "member-3" }, { action: "done" }][n - 1] });
  assert.deepEqual(await h.send("制作并核对时间轴"), ["member-0", "member-1", "member-3"]);
  assert.equal(h.reviews.length, 3);
  assert.ok(h.reviews.every(r => r.model === "deepseek-v4.1-flash" && !r.ctx.tools?.length));
  assert.match(JSON.stringify(h.reviews[0].ctx.messages), /member-2/);
  assert.equal(h.states.at(-1).notice, undefined);
  assert.equal(h.persisted.length, 4);
});

test("Flash converts a prose brief to parallel dependencies, returns work to the owner and ends silently", async () => {
  const tasks = [
    { id: "sound", title: "Cue sheet", assignee: "member-1" },
    { id: "art", title: "References", assignee: "member-2" },
    { id: "tech", title: "Measure audio", assignee: "member-3", dependsOn: ["sound"] },
    { id: "check", title: "Verify timing", assignee: "member-1", dependsOn: ["art", "tech"] },
  ];
  const h = supervisedHandoff({ respond: async ctx => ({ text: /You own task/u.test(ctx.systemPrompt) ? "Delivered" : "Sound and art in parallel; measure then verify.\n@江律 接棒" }),
    decide: n => n === 1 ? { action: "plan", tasks } : { action: "done" } });
  await h.send("按分工制作");
  assert.deepEqual(h.persisted.slice(1).map(m => [m.senderEmployeeId, m.routeMeta.round]),
    [["member-0", 1], ["member-1", 2], ["member-2", 2], ["member-3", 3], ["member-1", 4]]);
  assert.deepEqual(h.states.at(-1).tasks.map(t => t.status), tasks.map(() => "done"));
  assert.equal(h.states.at(-1).notice, undefined);
  assert.doesNotMatch(JSON.stringify(h.persisted), /"action"|__router__/);
});

test("an internal decision is not a user wait; only a corrected supervision can return it to a peer", async () => {
  for (const continuousHandoff of [false, true]) {
    const replies = ["Brief ready.", "待确认：起始帧有冲突，要洛音定。已交接陈默重渲。", "Timing verified."];
    const observations = [];
    const h = supervisedHandoff({ preferences: { continuousHandoff }, respond: async () => ({ text: replies.shift() }),
      recordDecision: (_id, data) => observations.push(data),
      decide: n => [{ action: "continue", next: "member-2" }, { action: "wait", owner: "member-2" },
        { action: "continue", next: "member-0" }, { action: "done" }][n - 1] });
    assert.deepEqual(await h.send("核对时间轴"), ["member-0", "member-2", "member-0"]);
    assert.equal(h.persisted.at(-1).routeMeta.returnReview, true);
    assert.equal(observations[1].issue, "unsubstantiatedWait");
    assert.equal(observations[2].correction, true);
    assert.ok(!h.states.some(s => s.notice === "awaitingUser"));
    assert.doesNotMatch(h.reviews[2].ctx.messages[0].content, /"action":"wait"/u);
  }
});

test("unsupported waits pause for review without following a suggested baton or restarting a brief", async () => {
  for (const continuousHandoff of [false, true]) {
    let valid = false;
    const h = supervisedHandoff({ preferences: { continuousHandoff },
      respond: async () => ({ text: "待确认：内部版本选择。\n> 你想用哪个格式？\n@江律 接棒" }),
      decide: () => valid ? { action: "done" } : { action: "wait" } });
    assert.deepEqual(await h.send("只需提供分工表"), ["member-0"]);
    assert.equal(h.states.at(-1).notice, "reviewPending");
    assert.equal(h.states.at(-1).resumable, true);
    assert.equal(h.states.at(-1).awaitingSpeakerIds, undefined);
    assert.equal(h.reviews.length, 2);
    valid = true;
    await h.orchestrator.continue({ sessionId: groupId });
    await settled(h.orchestrator);
    assert.equal(h.reviews.length, 3);
    assert.equal(h.persisted.length, 2);
    assert.equal(h.states.at(-1).notice, undefined);
  }
});

test("wait correction cannot use a stale owner, overrun the budget, ignore Stop or skip a real approval", async () => {
  for (const variant of ["owner", "budget", "stop", "offline", "permission", "protocol"]) {
    let online = true;
    const replies = ["Brief ready.", "@洛音 请确认帧号。"];
    const h = supervisedHandoff({ preferences: { maxRunTokens: 50_000 },
      resolveDecisionPin: async () => online ? { providerId: "starai-managed-test", modelId: "deepseek-v4.1-flash" } : undefined,
      respond: async () => variant === "permission" ? { text: "请您确认是否允许支付本次费用。" } : variant === "protocol"
        ? { text: "The draft is ready.", protocolSignals: { askUser: { question: "Export format:", options: ["PNG", "JPG"] } } }
        : { text: replies.shift() },
      decide: (n, _ctx, opts) => {
        if (n === 1) return { action: "continue", next: "member-2" };
        if (n === 2 && variant === "budget") opts.onUsage({ totalTokens: 50_000 });
        if (n === 3 && variant === "stop") h.orchestrator.stop(groupId);
        return { action: "wait", owner: variant === "owner" ? "member-0" : "member-2" };
      } });
    const real = variant === "permission" || variant === "protocol";
    assert.deepEqual(await h.send("核对时间轴"), real ? ["member-0"] : ["member-0", "member-2"], variant);
    assert.equal(h.reviews.length, real ? 0 : variant === "budget" ? 2 : 3, variant);
    assert.equal(h.states.at(-1).notice, real ? "awaitingUser" : ({ stop: "stopped", budget: "tokenLimit" }[variant] ?? "reviewPending"));
    if (variant === "protocol") {
      assert.match(h.persisted.at(-1).content, /Export format:\n\n- PNG\n- JPG/u);
      assert.equal(h.persisted.at(-1).routeMeta.askedUser, true);
      assert.equal(h.persisted.length, 2);
      assert.deepEqual(await h.send("继续接力"), []);
      assert.equal(h.states.at(-1).notice, "awaitingUser");
      assert.equal(h.reviews.length, 0);
    }
    if (variant === "offline") {
      online = false;
      await h.orchestrator.continue({ sessionId: groupId });
      await settled(h.orchestrator);
      assert.equal(h.states.at(-1).notice, "reviewPending");
      assert.equal(h.persisted.length, 3);
    }
  }
});

test("displaying a structured question neither duplicates it nor creates a proposed transfer", async () => {
  const question = "是否请 @陈默 开始制作？";
  for (const visible of [true, false]) {
    let first = true;
    const h = supervisedHandoff({ respond: async () => {
      if (!first) return { text: "Answer received." };
      first = false;
      return { text: visible ? "Export format:\n\n- PNG\n- JPG" : "Ready.", protocolSignals: { askUser: visible
        ? { question: "Export format:", options: ["PNG", "JPG"] } : { question } } };
    }, decide: () => ({ action: "done" }) });
    assert.deepEqual(await h.send("核对时间轴"), ["member-0"]);
    assert.equal(h.persisted.at(-1).content, visible ? "Export format:\n\n- PNG\n- JPG" : `Ready.\n\n${question}`);
    assert.equal(h.persisted.at(-1).routeMeta.proposedHandoff, undefined);
    assert.equal(h.states.at(-1).notice, "awaitingUser");
    assert.equal(h.reviews.length, 0);
    if (!visible) assert.equal((await h.send("好"))[0], "member-0");
  }
});

test("Flash wait and done add no messages; explicit questions, direct mentions and Stop outrank it", async () => {
  for (const action of ["wait", "done", "stop"]) {
    const h = supervisedHandoff({ respond: async () => ({ text: action === "wait"
      ? "Need your final format selection." : "Next step recorded.\n@江律 接棒" }),
      decide: () => {
        if (action === "stop") h.orchestrator.stop(groupId);
        return action === "stop" ? { action: "continue", next: "member-1" } : { action };
      } });
    assert.deepEqual(await h.send("只需提供分工表"), ["member-0"]);
    assert.equal(h.states.at(-1).notice, action === "wait" ? "awaitingUser" : action === "stop" ? "stopped" : undefined);
    assert.equal(h.persisted.length, 2);
  }
  const h = supervisedHandoff({ respond: async () => ({ text: "@用户 请选择格式？" }), decide: () => ({ action: "recover", next: "member-2" }) });
  assert.deepEqual(await h.send("开始制作"), ["member-0"]);
  assert.equal(h.states.at(-1).notice, "awaitingUser");
  assert.deepEqual(await h.send("@陈默 继续"), ["member-3"]);
  assert.equal(h.reviews.length, 0);
});

test("Flash can recover a transport interruption once without persisting a failed or duplicate worker", async () => {
  let attempts = 0;
  const h = supervisedHandoff({ respond: async () => {
    if (++attempts === 1) throw Object.assign(new Error("private provider detail"), { errorCode: "STREAM_FAILED" });
    return { text: "Brief only as requested." };
  }, decide: n => n === 1 ? { action: "recover", next: "member-0" } : { action: "done" } });
  assert.deepEqual(await h.send("只需提供分工表"), ["member-0"]);
  assert.deepEqual(supervisorState(h.reviews[0]).allowedDecisions, [{ action: "recover", next: "member-0" }, { action: "blocked" }]);
  assert.doesNotMatch(h.reviews[0].ctx.systemPrompt, /"action":"(?:wait|continue|plan|done)"/);
  assert.equal(attempts, 2);
  assert.equal(h.persisted[1].status, "complete");
  assert.doesNotMatch(JSON.stringify(h.reviews), /private provider detail/);
  assert.equal(h.states.at(-1).turnsStarted, 1);
});

test("a supervised wait binds the answer to the worker and a missing-grant fallback respects a baton", async () => {
  const h = supervisedHandoff({ respond: async () => ({ text: "Need your color selection before proceeding." }),
    decide: n => n === 1 ? { action: "continue", next: "member-2" } : { action: "wait" } });
  assert.deepEqual(await h.send("制作配色表"), ["member-0", "member-2"]);
  assert.deepEqual(supervisorState(h.reviews[1]).allowedDecisions.filter(d => d.action === "wait"), [{ action: "wait", owner: "member-2" }]);
  assert.match(h.reviews[1].ctx.systemPrompt, /"action":"wait"/);
  assert.deepEqual(h.states.at(-1).awaitingSpeakerIds, ["member-2"]);
  assert.deepEqual(await h.send("蓝色"), ["member-2"]);
  assert.equal(h.reviews.length, 2);
  for (const verdict of [null, { action: "continue", next: "member-0" }, { action: "done", next: "member-2" },
    { action: "plan", tasks: [{ id: "t", title: "Art", assignee: "member-2", outputs: ["../bad"] }] }]) {
    const replies = ["Brief\n@陈默 接棒", "Delivered"];
    const f = supervisedHandoff({ respond: async () => ({ text: replies.shift() }), decide: () => verdict,
      ...(verdict === null ? { resolveDecisionPin: async () => undefined } : {}) });
    assert.deepEqual(await f.send("按分工制作"), ["member-0", "member-3"]);
  }
});

test("a missing deliverable can be repaired once, without repeating a sibling or unlocking inputs early", async t => {
  const projectPath = mkdtempSync(join(process.env.PI_SCRATCH_DIR || tmpdir(), "group-repair-"));
  t.after(() => rmSync(projectPath, { recursive: true, force: true }));
  const tasks = [
    { id: "timing", title: "Measurements", assignee: "member-1", outputs: ["timing.json"] },
    { id: "art", title: "Art", assignee: "member-2" },
    { id: "check", title: "Verify", assignee: "member-1", dependsOn: ["timing"] },
  ];
  const h = supervisedHandoff({ projectPath, respond: async ctx => {
    if (ctx.systemPrompt.includes("姓名：陈默")) writeFileSync(join(projectPath, "timing.json"), "{}");
    if (ctx.systemPrompt.includes("You own task check")) assert.equal(readFileSync(join(projectPath, "timing.json"), "utf8"), "{}");
    return { text: "Report" };
  }, decide: n => n === 1 ? { action: "plan", tasks } : n === 2 ? { action: "recover", task: "timing", next: "member-3" } : { action: "done" } });
  assert.deepEqual(await h.send("制作素材"), ["member-0", "member-1", "member-2", "member-3", "member-1"]);
  assert.deepEqual(h.states.at(-1).tasks.map(t => t.status), ["done", "done", "done"]);
});

test("a supervised board survives a turn cut and only schedules unfinished tasks on Continue", async () => {
  const tasks = [
    { id: "a", title: "A", assignee: "member-2" },
    { id: "b", title: "B", assignee: "member-3", dependsOn: ["a"] },
  ];
  const h = supervisedHandoff({ preferences: { maxTurns: 2 }, respond: async () => ({ text: "Completed stage" }),
    decide: n => n === 1 ? { action: "plan", tasks } : { action: "done" } });
  assert.deepEqual(await h.send("按计划分工"), ["member-0", "member-2"]);
  assert.ok(h.states.at(-1).resumable);
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.deepEqual(h.persisted.slice(1).map(m => m.senderEmployeeId), ["member-0", "member-2", "member-3"]);
  assert.deepEqual(h.states.at(-1).tasks.map(t => t.status), ["done", "done"]);
});

test("an interrupted stage can settle silently on prior evidence, but cannot silently lose the first reply", async () => {
  for (const action of ["wait", "done"]) {
    let calls = 0;
    const h = supervisedHandoff({ respond: async () => {
      if (++calls === 1) return { text: "Prior delivery" };
      throw Object.assign(new Error("transport"), { errorCode: "NETWORK_ERROR" });
    }, decide: n => n === 1 ? { action: "continue", next: "member-1" } : { action } });
    assert.deepEqual(await h.send("核对已有交付"), action === "wait" ? ["member-0", "member-1"] : ["member-0"]);
    assert.notEqual(h.states.at(-1).notice, "awaitingUser");
    if (action === "wait") assert.equal(h.persisted.at(-1).status, "error");
    assert.equal(calls, 2);
  }
  for (const action of ["recover", "done"]) {
    let calls = 0;
    const h = supervisedHandoff({ respond: async () => {
      calls++;
      throw Object.assign(new Error("transport"), { errorCode: "TIMEOUT" });
    }, decide: () => action === "recover" ? { action, next: "member-3" } : { action } });
    assert.deepEqual(await h.send("@陈默 继续"), ["member-3"]);
    assert.equal(calls, action === "recover" ? 2 : 1);
    assert.equal(h.persisted.at(-1).status, "error");
    assert.equal(h.reviews.length, 1);
  }
});

test("a read-only brief cannot deliver a production request and a stale decision cannot start a peer", async () => {
  for (const changed of [false, true]) {
    const replies = ["Brief only.\n@陈默 接棒", "Delivered."];
    const h = supervisedHandoff({ respond: async () => ({ text: replies.shift() }), decide: () => {
      if (changed) h.orchestrator.configChanged(groupId, { ...h.session.groupConfig, mutedIds: ["member-3"] });
      return changed ? { action: "continue", next: "member-3" } : { action: "done" };
    } });
    assert.deepEqual(await h.send("按提示词开始制作"), changed ? ["member-0"] : ["member-0", "member-3"]);
  }
});

test("unexpected upstream cancellation is not a user Stop or an unbounded pending board task", async () => {
  const tasks = [{ id: "a", title: "A", assignee: "member-2" }];
  let failures = 0;
  const h = supervisedHandoff({ respond: async ctx => {
    if (ctx.systemPrompt.includes("You own task a")) {
      failures++;
      throw Object.assign(new Error("lost stream"), { name: "AbortError" });
    }
    return { text: "Brief or review" };
  }, decide: n => n === 1 ? { action: "plan", tasks } : { action: "recover", next: "member-2" } });
  await h.send("开始制作");
  assert.equal(failures, 2);
  assert.equal(h.states.at(-1).tasks[0].status, "failed");
  assert.equal(h.persisted[2].routeMeta.failure, "interrupted");
});

test("collective greetings, introductions and polls reach the whole group once without a routing call", async () => {
  const { send, calls, persisted, states } = discussion();
  const prompts = [
    "你们好", "大家在吗？", "你们分别介绍一下自己", "大家怎么看？", "每个人都说说自己的观点",
    "Hello everyone!", "你們好", "請大家自我介紹一下", "大家有什麼建議？",
  ];
  for (const text of prompts) {
    assert.deepEqual(await send(text), ["member-0", "member-1", "member-2"], text);
    assert.equal(persisted.at(-1).routeMeta.kind, "broadcast");
    assert.equal(persisted.at(-1).routeMeta.round, 1);
  }
  assert.equal(calls.length, 3 * prompts.length);
  assert.equal(states.at(-1).running, false);
  assert.equal(states.at(-1).completedSpeakerIds.length, 3);
});

test("precise mentions and muted-only targets never leak to other employees", async () => {
  const { send, calls, states } = discussion({ mutedIds: ["member-2"] });
  assert.deepEqual(await send("@陆鸣 你们好"), []);
  assert.equal(states.at(-1).notice, "noTargets");
  assert.deepEqual(await send("@林澈 @林澈 @陆鸣 大家怎么看？"), ["member-1"]);
  assert.deepEqual(await send("@所有人 大家好"), ["member-0", "member-1"]);
  assert.equal(calls.length, 3);
});

test("broadcast and explicit mentions are not truncated to the concurrency limit", async () => {
  const names = ["甲", "乙", "丙", "丁", "戊", "己", "庚"];
  const { send, states } = discussion({ names, maxRounds: 1 });
  for (const text of ["@all check", names.map((name) => `@${name}`).join(" ")]) {
    assert.deepEqual(await send(text), names.map((_, i) => `member-${i}`));
  }
  assert.equal(Math.max(...states.map((s) => s.activeSpeakerIds.length)), 3);
  assert.ok(states.some((s) => s.queuedSpeakerIds.includes("member-6")));
});

test("other opinions only solicit missing speakers; inconclusive fallback rotates across user messages", async () => {
  const { send } = discussion();
  assert.deepEqual(await send("@陈默 @林澈 请回答"), ["member-0", "member-1"]);
  assert.deepEqual(await send("其他人还有意见吗？"), ["member-2"]);
  const ids = new Set();
  for (let i = 0; i < 3; i++) {
    const replies = await send("聊聊近况");
    assert.equal(replies.length, 1);
    ids.add(replies[0]);
  }
  assert.equal(ids.size, 3);
  assert.deepEqual(await send("帮我设计一个首页"), ["member-1"]);
});

test("mention-only and everyone policies respect explicit targeting and a hard turn budget", async () => {
  const only = discussion({ preferences: { replyPolicy: "mentions" } });
  assert.deepEqual(await only.send("大家好"), []);
  assert.equal(only.states.at(-1).notice, "mentionRequired");
  assert.deepEqual(await only.send("@陆鸣 补充一下"), ["member-2"]);
  assert.deepEqual(await only.send("@所有人 hi"), ["member-0", "member-1", "member-2"]);
  const all = discussion({ preferences: { replyPolicy: "everyone", maxTurns: 2 } });
  assert.deepEqual(await all.send("修改文案"), ["member-0", "member-1"]);
  assert.equal(all.states.at(-1).notice, "turnLimit");
  assert.deepEqual(await all.send("@陆鸣 你好"), ["member-2"]);
});

test("a short budget lists only the unserved targets, not uninvolved peers", async () => {
  for (const mode of ["discuss", "parallel"]) {
    const run = discussion({ mode, preferences: { maxTurns: 1 } });
    assert.deepEqual(await run.send("@林澈 @陆鸣 你们好"), ["member-1"]);
    assert.deepEqual(run.states.at(-1).skippedSpeakerIds, ["member-2"]);
    assert.equal(run.states.at(-1).notice, "turnLimit");
    assert.equal((await run.send("@all hi")).length, 1);
    assert.equal(run.states.at(-1).skippedSpeakerIds.length, 2);
  }
});

test("supervisor deduplicates valid speakers, sees previous rounds and stops within budget", async () => {
  const decisions = [];
  const { send, states } = discussion({
    preferences: { maxTurns: 2 },
    completeTurn: async (_provider, context, _thinking, opts) => {
      if (!opts.maxOutputTokens) return { text: "peer opinion" };
      decisions.push(context);
      return { text: JSON.stringify({ nextSpeakers: decisions.length === 1
        ? ["ghost", "member-1", "member-1"] : ["member-1", "member-2", "member-0"], done: false }) };
    },
  });
  assert.deepEqual(await send("请讨论一下交付风险"), ["member-1", "member-2"]);
  assert.equal(decisions.length, 2);
  assert.match(JSON.stringify(decisions[1].messages), /peer opinion/);
  assert.equal(states.at(-1).round, 2);
  assert.equal(states.at(-1).notice, "turnLimit");
});

test("a greeting before a task is not a collective request", async () => {
  const { send, calls } = discussion();
  assert.deepEqual(await send("大家好，帮我设计首页"), ["member-1"]);
  assert.match(JSON.stringify(calls[0].messages), /大家好，帮我设计首页/);
});

test("unknown and ambiguous handles never choose an unrelated employee", async () => {
  const { send, states, calls } = discussion({ names: ["小林", "小林", "陆鸣"] });
  for (const text of ["@小林 请发言", "@不存在 你们好"]) {
    assert.deepEqual(await send(text), [], text);
    assert.equal(states.at(-1).notice, "noTargets");
  }
  assert.deepEqual(await send("@member-1、@陆鸣 请说说"), ["member-1", "member-2"]);
  assert.deepEqual(await send("@小林 @陆鸣 请说说"), ["member-2"]);
  assert.equal(states.at(-1).notice, "skippedTargets");
  assert.deepEqual(await send("@member-1 @所有人 注意"), ["member-0", "member-1", "member-2"]);
  assert.equal(calls.length, 6);
});

test("stopping a batch ignores late provider replies and does not start queued speakers", { timeout: 5000 }, async () => {
  const started = Promise.withResolvers();
  const provider = Promise.withResolvers();
  let count = 0;
  const { send, orchestrator, states, persisted, events } = discussion({
    names: ["A", "B", "C", "D"],
    completeTurn: async () => {
      if (++count === 3) started.resolve();
      return provider.promise;
    },
  });
  const pending = send("你们好");
  await started.promise;
  assert.deepEqual(states.at(-1).queuedSpeakerIds, ["member-3"]);
  assert.equal(orchestrator.stop(groupId), true);
  provider.resolve({ text: "too late" });
  assert.deepEqual(await pending, []);
  assert.equal(count, 3);
  assert.equal(persisted.length, 1);
  assert.equal(states.at(-1).notice, "stopped");
  assert.equal(states.at(-1).running, false);
  assert.deepEqual(states.at(-1).queuedSpeakerIds, []);
  assert.equal(events.filter(({ event }) => event.type === "agent_end").length, 1);
});

test("the supervisor can close early or ask the leader to synthesize actual replies", async () => {
  for (const summarize of [false, true]) {
    let routes = 0;
    const contexts = [];
    const { send, persisted } = discussion({
      completeTurn: async (_provider, context, _thinking, opts) => {
        if (opts.maxOutputTokens) {
          const decision = [
            { nextSpeakers: ["member-1"], done: false },
            { nextSpeakers: ["member-2"], done: false },
            { nextSpeakers: [], done: true, summarize },
          ][routes++];
          return { text: JSON.stringify(decision) };
        }
        contexts.push(JSON.stringify(context.messages));
        return { text: "point-" + contexts.length };
      },
    });
    const ids = await send("讨论一下项目风险");
    assert.deepEqual(ids, summarize ? ["member-1", "member-2", "member-0"] : ["member-1", "member-2"]);
    assert.equal(routes, 3);
    assert.match(contexts[1], /point-1/);
    if (summarize) {
      assert.match(contexts[2], /point-1.*point-2/);
      assert.equal(persisted.at(-1).routeMeta.kind, "summary");
    }
  }
});

test("later batches stay independent and only successful responders count for follow-ups", async () => {
  const contexts = [];
  const { send, states } = discussion({
    names: ["A", "B", "C", "D"],
    completeTurn: async (_provider, context) => {
      contexts.push(JSON.stringify(context.messages));
      if (contexts.length === 2) throw new Error("unavailable");
      return { text: "batch response" };
    },
  });
  await send("大家好");
  assert.deepEqual(states.at(-1).failedSpeakerIds, ["member-1"]);
  assert.equal(states.at(-1).completedSpeakerIds.length, 3);
  assert.equal(states.at(-1).turnsStarted, 4);
  assert.doesNotMatch(contexts[3], /batch response/);
  assert.deepEqual(await send("其他人呢？"), ["member-1"]);
  assert.match(contexts[4], /batch response/);
  assert.doesNotMatch(contexts[4], /unavailable/);
});

test("traditional Chinese follow-ups invite only missing members", async () => {
  const { send, states } = discussion();
  assert.deepEqual(await send("@陈默 @林澈 請發言"), ["member-0", "member-1"]);
  assert.deepEqual(await send("其他人還有意見嗎？"), ["member-2"]);
  await send("@全體成員，請回答");
  assert.deepEqual(await send("其他人呢？"), []);
  assert.equal(states.at(-1).notice, "allSpoken");
});

const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const vision = { input: ["text", "image"] };
const imageBlocks = (context) => context.messages.flatMap((message) =>
  Array.isArray(message.content) ? message.content.filter((part) => part.type === "image") : []);

function screenshot(t, name = "image.png") {
  const dataDir = mkdtempSync(join(process.env.PI_SCRATCH_DIR || tmpdir(), "group-image-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const scratch = join(dataDir, "scratch", groupId);
  mkdirSync(scratch, { recursive: true });
  const path = join(scratch, name);
  writeFileSync(path, pixel);
  return { dataDir, chip: formatPromptPathText(path), image: { path, name, kind: "image", mimeType: "image/png" } };
}

test("a mentioned designer receives real image bytes at the chip and retries from the saved blob", async (t) => {
  const { dataDir, chip, image } = screenshot(t, "page preview.png");
  const h = discussion({ dataDir, modelFor: () => vision });
  const text = `${chip} @林澈 看下这个页面有哪些问题`;
  const first = await h.orchestrator.sendAndWait({ sessionId: groupId, text, attachments: [image] });
  assert.equal(h.calls.length, 1);
  assert.equal(h.persisted[1].senderEmployeeId, "member-1");
  const block = { type: "image", data: pixel.toString("base64"), mimeType: "image/png" };
  assert.deepEqual(imageBlocks(h.calls[0]), [block]);
  assert.deepEqual(h.calls[0].messages.at(-1).content, [
    { type: "text", text: "[用户]:\n" }, block, { type: "text", text: " @林澈 看下这个页面有哪些问题" },
  ]);
  const [saved] = h.persisted[0].attachments;
  assert.match(saved.ref, /^attachments\/[a-f0-9]{64}$/);
  assert.equal(saved.inlinePath, chip);
  assert.deepEqual(readFileSync(join(dataDir, saved.ref)), pixel);
  assert.equal(JSON.stringify([h.persisted, h.events, h.states]).includes(block.data), false);
  rmSync(image.path);
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: `@林澈 再看 ${chip} 这里`,
    truncateFromMessageId: first.userMessageId, attachments: [{ ...image, path: saved.ref, inlinePath: saved.inlinePath }] });
  assert.equal(h.persisted.length, 2);
  assert.deepEqual(imageBlocks(h.calls[1]), [block]);
  assert.equal(h.calls[1].messages[0].content[1].type, "image");
  assert.equal(h.persisted[0].revisionRootId, first.userMessageId);
  await h.send("@陆鸣 另一个问题");
  assert.deepEqual(imageBlocks(h.calls.at(-1)), [block]);
});

test("an image-only broadcast uses each employee's resolved capabilities and no router images", async (t) => {
  const { dataDir, image } = screenshot(t);
  const h = discussion({ dataDir, preferences: { replyPolicy: "everyone" },
    modelFor: (id) => id === "member-1" ? { input: ["text"], modalities: { input: ["text", "image"] } }
      : id === "member-2" ? { input: ["text"] } : undefined });
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: "", attachments: [image] });
  assert.equal(h.calls.length, 3);
  for (const call of h.calls) {
    const seesImage = call.systemPrompt.includes("姓名：林澈");
    assert.equal(imageBlocks(call).length, seesImage ? 1 : 0);
    if (!seesImage) assert.match(call.messages.at(-1).content, /image\.png/);
  }
  assert.equal(h.persisted[0].content, "");
  await assert.rejects(h.orchestrator.send({ sessionId: groupId, text: " ", attachments: [] }));
});

test("images stay on the current input across supervisor rounds, repeated chips and a transient retry", async (t) => {
  const { dataDir, image, chip } = screenshot(t);
  const router = [], employees = [];
  const h = discussion({ dataDir, modelFor: () => vision, maxRounds: 2, retryDelaysMs: [0],
    completeTurn: async (_provider, ctx, _thinking, options) => {
      if (options.maxOutputTokens) {
        router.push(ctx);
        return { text: JSON.stringify({ nextSpeakers: [`member-${router.length - 1}`], done: false }) };
      }
      employees.push(ctx);
      if (employees.length === 1) throw new Error("503 service unavailable");
      return { text: `peer reply ${chip}` };
    } });
  h.persisted.push({ role: "user", id: "older", content: `old marker ${chip}` });
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: `Compare ${chip} to ${chip} now`, attachments: [image, image] });
  assert.equal(router.length, 2);
  assert.ok(router.every((call) => imageBlocks(call).length === 0));
  assert.equal(employees.length, 3);
  for (const call of employees) {
    assert.equal(imageBlocks(call).length, 2);
    const content = call.messages[0].content;
    assert.ok(content[0].text.includes(`old marker ${chip}`));
    assert.equal(content[2].text, " to ");
  }
  assert.ok(employees.at(-1).messages[0].content.at(-1).text.includes(`peer reply ${chip}`));
});

test("group images respect session roots and invalid retries do not truncate a turn", async (t) => {
  const { dataDir, image } = screenshot(t);
  const h = discussion({ dataDir, modelFor: () => vision });
  const outside = join(dataDir, "outside.png");
  writeFileSync(outside, pixel);
  await h.send(`@林澈 ${formatPromptPathText(outside)}`);
  assert.deepEqual(imageBlocks(h.calls[0]), []);
  await assert.rejects(h.orchestrator.send({ sessionId: groupId, text: "@林澈 retry",
    truncateFromMessageId: h.persisted[0].id, attachments: [{ ...image, path: outside }] }),
    { errorCode: "PATH_OUTSIDE_WORKSPACE" });
  assert.deepEqual(h.truncateCalls, []);
  assert.equal(h.persisted.length, 2);
  assert.equal(h.calls.length, 1);
});

test("oversized image dimensions fall back even for a vision employee", async (t) => {
  const { dataDir, image, chip } = screenshot(t);
  const oversized = Buffer.from(pixel);
  oversized.writeUInt32BE(50000, 16);
  writeFileSync(image.path, oversized);
  const h = discussion({ dataDir, modelFor: () => vision });
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: `@林澈 ${chip}`, attachments: [image] });
  assert.deepEqual(imageBlocks(h.calls[0]), []);
  assert.equal(h.calls[0].messages[0].content.split(chip).length, 2);
  assert.equal(h.persisted[0].attachments?.[0].size, oversized.length);
});

test("the one-shot provider stream sees a selected image, while a handle in its filename cannot broadcast it", async (t) => {
  const { dataDir } = screenshot(t);
  const outside = join(dataDir, "mockup @everyone preview.png");
  writeFileSync(outside, pixel);
  const [selected] = await referenceComposerFiles(dataDir, groupId, null, [outside]);
  assert.ok(selected.localReference);
  const baseUrl = "https://example.invalid/v1";
  const model = modelConfigWithBinding(genericModelConfig("fixture", baseUrl), {
    thinkingLevels: ["off"], supportsImages: true,
  });
  const seen = [];
  const faux = createFauxCore({ api: "openai-responses", provider: "fixture" });
  faux.setResponses([fauxAssistantMessage([{ type: "text", text: "reviewed" }])]);
  const h = discussion({ dataDir, modelFor: () => model,
    completeTurn: (provider, context, thinking, options) => completeOneShot({
      ...provider, id: "fixture", modelId: "fixture", baseUrl, apiStyle: "responses", authKind: "none",
      supportsReasoning: false, supportedThinkingLevels: ["off"],
    }, context, thinking, {
      ...options,
      stream: (resolved, input, streamOptions) => {
        const normalized = normalizeContext(input);
        seen.push({ resolved, normalized });
        return faux.streamSimple(resolved, normalized, streamOptions);
      },
    }),
  });
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: `${formatPromptPathText(selected.path)} @林澈 review`, attachments: [selected] });
  assert.equal(h.persisted[1].content, "reviewed");
  assert.equal(h.persisted[1].senderEmployeeId, "member-1");
  assert.equal(seen.length, 1);
  assert.ok(seen[0].resolved.input.includes("image"));
  assert.deepEqual(imageBlocks(seen[0].normalized), [{ type: "image", mimeType: "image/png", data: pixel.toString("base64") }]);
  assert.ok(!JSON.stringify(seen[0].normalized).includes(selected.path));
  assert.equal(h.persisted[0].attachments[0].localReference, undefined);
});

test("image-only routing replays more than four stored images and reports missing blobs", async (t) => {
  const { dataDir, image } = screenshot(t, "@everyone.png");
  const h = discussion({ dataDir, modelFor: () => vision });
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: "", attachments: [image] });
  assert.match(h.calls[0].messages[0].content, /image/i);
  assert.doesNotMatch(h.calls[0].messages[0].content, /@everyone/);
  assert.equal(h.persisted[1].senderEmployeeId, "member-1");
  rmSync(image.path);
  await h.send("@林澈 继续分析");
  assert.deepEqual(h.calls.at(-1).messages.map((m) => m.role), ["user", "assistant", "user"]);
  assert.equal(imageBlocks(h.calls.at(-1)).length, 1);
  h.persisted[0].attachments = Array(9).fill(h.persisted[0].attachments[0]);
  await h.send("@陈默 看图");
  assert.equal(imageBlocks(h.calls.at(-1)).length, 9);
  assert.ok(!h.persisted.at(-1).routeMeta.warnings?.includes("imageUnavailable"));
  rmSync(join(dataDir, h.persisted[0].attachments[0].ref));
  await h.send("@陆鸣 再看看");
  assert.equal(imageBlocks(h.calls.at(-1)).length, 0);
  assert.ok(h.persisted.at(-1).routeMeta.warnings.includes("imageUnavailable"));
  assert.equal(JSON.stringify([h.persisted, h.events, h.states]).includes(pixel.toString("base64")), false);
});

test("workspace excerpts require explicit chips and successful scoped host reads; linked sessions stay in project", async (t) => {
  const { dataDir } = screenshot(t);
  const path = join(dataDir, "note.md");
  writeFileSync(path, "MUST_NOT_READ_DISK_DIRECTLY");
  const reads = [];
  const h = discussion({ dataDir, projectPath: dataDir, read: (req) => {
    reads.push(req);
    if (req.args.offset === 0) return { ok: false, isError: true, content: { content: "DENIED_DETAIL" } };
    return { ok: true, content: { content: "selected code only" } };
  }, referenced: {
    local: { id: "local", projectPath: dataDir, messages: [{ role: "user", content: "linked goal" }] },
    foreign: { id: "foreign", projectPath: "/other", messages: [{ role: "user", content: "OUT_OF_SCOPE" }] },
  } });
  await h.send(`@陈默 ${path}`);
  assert.equal(reads.length, 0);
  const file = { kind: "file", name: "note.md", path };
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: "@所有人 pi-desktop://session/local pi-desktop://session/foreign",
    attachments: [file, { ...file, lineRange: { start: 3, end: 5 } }] });
  assert.equal(reads.length, 2);
  assert.ok(reads.every((r) => r.sessionId === groupId && r.toolName === "Read" && r.workspaceOnly === true));
  assert.deepEqual(reads[1].args, { path, offset: 2, limit: 3 });
  for (const ctx of h.calls.slice(-3)) {
    assert.match(ctx.systemPrompt, /no tools/i);
    assert.match(JSON.stringify(ctx.messages), /selected code only/);
    assert.match(JSON.stringify(ctx.messages), /linked goal/);
    assert.doesNotMatch(JSON.stringify(ctx), /DENIED_DETAIL|OUT_OF_SCOPE|MUST_NOT_READ_DISK_DIRECTLY|normal tool permissions/);
  }
  assert.doesNotMatch(JSON.stringify([h.persisted, h.events]), /selected code only/);
  assert.ok(h.persisted.at(-1).routeMeta.warnings.includes("fileUnavailable"));
});

test("a final explicit handoff can extend a simple task once but cannot loop or override user targeting", async () => {
  const completeTurn = async (_p, ctx, _level, opts) => ({ text: opts.maxOutputTokens
    ? '{"nextSpeakers":["member-0"],"done":true}'
    : ctx.systemPrompt.includes("姓名：陈默") ? `${"x".repeat(300)}\n@陆鸣 接棒` : "@陈默 接棒" });
  const h = discussion({ completeTurn });
  assert.deepEqual(await h.send("检查下设计"), ["member-0", "member-2"]);
  assert.equal(h.persisted.at(-1).routeMeta.kind, "handoff");
  assert.deepEqual(await h.send("@陈默 检查"), ["member-0"]);
  assert.deepEqual(await discussion({ completeTurn, mutedIds: ["member-2"] }).send("检查"), ["member-0"]);
  assert.deepEqual(await discussion({ completeTurn, preferences: { maxTurns: 1 } }).send("检查"), ["member-0"]);
});

test("structured modes cover large rosters, rotate short budgets and keep provider roles valid", async () => {
  const names = ["A", "B", "C", "D", "E", "F"];
  for (const mode of ["parallel", "debate", "handoff"]) {
    const h = discussion({ mode, names });
    const ids = await h.send("plan");
    assert.equal(new Set(ids).size, 6, mode);
    assert.ok(h.calls.every((ctx) => ctx.messages[0].role === "user" && ctx.messages.at(-1).role === "user"));
    const limited = discussion({ mode, names, preferences: { maxTurns: 2 } });
    const first = await limited.send("plan");
    assert.equal(limited.states.at(-1).notice, "turnLimit");
    const second = await limited.send("plan again");
    assert.equal(new Set([...first, ...second]).size, 4, mode);
  }
  assert.deepEqual(await discussion({ mode: "debate", names: names.slice(0, 2) }).send("plan"), ["member-1", "member-0"]);
});

test("fallback preserves thinking, reports the change and handles empty completions without leaking raw provider text", async () => {
  const h = discussion({ members: [{ record: makeSubagent({ id: "a", displayName: "Amy", model: "vendor/model", thinkingLevel: "high" }), body: "" }],
    resolveLaunch: async ({ overridePin, overrideThinking }) => {
      if (overridePin) throw new Error("not available");
      return { provider: {}, providerId: "default", modelId: "other", thinkingLevel: overrideThinking };
    }, completeTurn: async (_p, _c, level) => {
      assert.equal(level, "high");
      throw Object.assign(new Error("Private provider text"), { errorCode: "EMPTY_COMPLETION" });
    } });
  await h.send("@Amy hello");
  assert.equal(h.persisted.at(-1).routeMeta.failure, "empty");
  assert.ok(h.persisted.at(-1).routeMeta.warnings.includes("modelFallback"));
  assert.doesNotMatch(JSON.stringify([h.persisted, h.events]), /Private provider text/);
});

test("a group shares one lookup per run, keeps only latest explicit decisions and respects exclusions", async () => {
  const lookups = [];
  const h = discussion({ preferences: { ignoredDecisions: ["ignored"] }, searchGroup: (params) => {
    lookups.push(params);
    const hit = (messageId, snippet) => ({ messageId, snippet, role: "user", createdAt: "2026-01-01" });
    return params.decisions ? [hit("new", "决定：框架：React"), hit("old", "决定：框架：Vue"), hit("ignored", "记住：hidden"), hit("key", "记住：password=example")]
      : [hit("source", "Ocean palette from last month"), hit("old", "决定：框架：Vue"), hit("ignored", "记住：hidden")];
  } });
  await h.send("@所有人 Ocean palette");
  assert.equal(lookups.length, 2);
  assert.ok(lookups.every((call) => call.sessionId === groupId));
  assert.equal(h.calls.length, 3);
  for (const ctx of h.calls) {
    const text = JSON.stringify(ctx.messages);
    assert.match(text, /React/);
    assert.match(text, /Ocean palette from last month/);
    assert.doesNotMatch(text, /Vue|password|hidden/);
  }
  const disabled = discussion({ preferences: { autoMemory: false, recallHistory: false }, searchGroup: () => lookups.push(1) });
  await disabled.send("@林澈 Ocean palette");
  assert.equal(lookups.length, 2);
});

test("group auto uses each resolved model's window, output reserve and lower catalog or manual limits", () => {
  const provider = { modelId: "gateway/GPT-6.3-astra", modelConfig: { contextWindow: 1_050_000, maxTokens: 128000 } };
  assert.equal(inputBudget(provider, {}), 922000 - 1);
  assert.equal(inputBudget(provider, { contextBudget: 24000 }), 24000);
  assert.equal(inputBudget({ ...provider, modelConfig: { contextWindow: 1_000_000, catalogContextWindow: 128000 } }, {}), 128000 - 16384 - 1);
  assert.equal(inputBudget({ ...provider, modelId: "claude-opus-5-5" }, {}), 922000 - 1);
  assert.equal(routerContext(provider, {}, "sys", "", "x".repeat(19000)), null);
});

test("auto projects long complete peer history beyond 20 messages without losing the current request", async () => {
  const modelId = "gpt-6.3-astra", providerId = "starai-managed-top";
  const provider = { id: providerId, modelId, modelConfig: { ...genericModelConfig(modelId), contextWindow: 1_000_000 } };
  const h = discussion({ resolveLaunch: async () => ({ providerId, modelId, provider, thinkingLevel: "high" }) });
  for (let i = 0; i < 30; i++) h.persisted.push({ id: `old-${i}`, role: "assistant", senderEmployeeId: "member-0",
    content: "x".repeat(30000) + `middle-${i}-end` + "y".repeat(30000), status: "complete" });
  h.persisted.push({ id: "broken", role: "assistant", content: "private-failure", status: "error" });
  await h.send("@林澈 verify latest");
  assert.equal(h.calls.length, 1);
  const cost = contextCost(h.calls[0]);
  assert.ok(cost > 600000 && cost <= inputBudget(provider, {}), `projected cost: ${cost}`);
  const text = JSON.stringify(h.calls[0].messages);
  assert.ok(text.includes("middle-0-end") && text.includes("middle-29-end") && text.includes("verify latest"));
  assert.ok(!text.includes("private-failure"));
});

test("only the employee crossing its threshold compacts history; retain pins, recent work and the active task", () => {
  const history = Array.from({ length: 40 }, (_, i) => ({ id: String(i), role: "user", content: `decision-${i}: ` + "x".repeat(8000) + ` middle-${i} ` + "y".repeat(8000) }));
  history.push({ id: "latest", role: "user", content: "current request" });
  const send = contextWindow => boundedGroupContext({ systemPrompt: "sys" }, history, "member", { sources: new Map() },
    { provider: { modelConfig: { contextWindow, input: ["text"] } } }, undefined, { groupMemory: "pinned task" }, { decisions: [], matches: [] }, "engineer");
  const small = send(240000), large = send(1_000_000);
  const compressed = JSON.stringify(small.messages);
  assert.ok(contextCost(small) < 200000 && contextCost(large) > 210000);
  assert.ok(compressed.includes("current request") && compressed.includes("pinned task") && compressed.includes("middle-39"));
  assert.ok(compressed.includes("decision-0:") && !compressed.includes("middle-0 "));
  assert.ok(JSON.stringify(large.messages).includes("middle-0 "));
  assert.ok(history[0].content.includes("middle-0 "));
});

test("model windows cap the actual projected input, including images, and the router can fall back", () => {
  const provider = { modelConfig: { input: ["text", "image"], contextWindow: 128000, catalogContextWindow: 12288 } };
  const config = { contextBudget: 48000, groupMemory: "蓝".repeat(1200) };
  const limit = inputBudget(provider, config);
  assert.equal(limit, 6144 - 1);
  assert.equal(inputBudget({ modelConfig: { contextWindow: 128000, catalogContextWindow: 8192 } }, config), 4095);
  assert.equal(inputBudget({}, {}), 256000 - 16384 - 1);
  assert.equal(inputBudget({ modelConfig: { contextWindow: 128000 } }, {}), 128000 - 16384 - 1);
  assert.equal(inputBudget({ modelConfig: { contextWindow: 256000 } }, {}), 256000 - 16384 - 1);
  assert.equal(inputBudget({ modelConfig: { contextWindow: 256000 } }, { contextBudget: 24000 }), 24000);
  assert.equal(routerContext(provider, config, "sys", "", "文".repeat(4000)), null);
  assert.equal(routerContext({}, config, "sys", "", "x".repeat(18500)), null);
  const image = { kind: "image", name: "image.png", mimeType: "image/png" };
  const request = { id: "latest", role: "user", content: "keep this request", attachments: [image] };
  const sources = new Map([[request, [{ message: image, inlineData: "YWJj" }]]]);
  const history = [{ id: "old", role: "assistant", senderEmployeeId: "a", content: "previous answer" }, request];
  const ctx = boundedGroupContext({ systemPrompt: "optional".repeat(600), requiredPrompt: "identity and rules" },
    history, "a", { sources }, { provider }, undefined, config, { decisions: [], matches: [] }, "designer");
  assert.ok(contextCost(ctx) <= limit);
  assert.equal(ctx.systemPrompt, "identity and rules");
  assert.equal(ctx.messages[0].role, "user");
  assert.match(JSON.stringify(ctx.messages), /keep this request/);
  assert.match(JSON.stringify(ctx.messages), /蓝{1200}/);
  assert.ok(ctx.messages[0].content.some((part) => part.type === "image" && part.data === "YWJj"));
});

test("missing group search does not lose pinned notes or send an oversized routing request", async () => {
  const h = discussion({ preferences: { groupMemory: "remember Ocean" }, searchGroup: () => { throw new Error("offline"); } });
  const text = "Ocean " + "x".repeat(19000);
  await h.send(text);
  assert.ok(h.calls.length > 0);
  for (const ctx of h.calls) {
    assert.ok(JSON.stringify(ctx.messages).includes(text));
    assert.match(JSON.stringify(ctx.messages), /remember Ocean/);
    assert.ok(contextCost(ctx) <= 24000);
  }
});

test("a run token budget stops new speakers once provider usage reaches it", async () => {
  const usage = (totalTokens) => ({ inputTokens: totalTokens, outputTokens: 0, totalTokens });
  const h = discussion({ mode: "handoff", preferences: { maxRunTokens: 50_000 },
    completeTurn: async () => ({ text: "stage done", usage: usage(30_000) }) });
  assert.deepEqual(await h.send("ship the release plan"), ["member-0", "member-1"]);
  const last = h.states.at(-1);
  assert.equal(last.notice, "tokenLimit");
  assert.equal(last.tokensUsed, 60_000);
  assert.equal(last.maxRunTokens, 50_000);
  assert.equal(last.running, false);

  const unlimited = discussion({ mode: "handoff",
    completeTurn: async () => ({ text: "stage done", usage: usage(30_000) }) });
  assert.equal((await unlimited.send("ship the release plan")).length, 3);
  assert.equal(unlimited.states.at(-1).tokensUsed, undefined);
  assert.notEqual(unlimited.states.at(-1).notice, "tokenLimit");
});

test("routing calls spend the run token budget", async () => {
  let routes = 0;
  const usage = (totalTokens) => ({ inputTokens: totalTokens, outputTokens: 0, totalTokens });
  const h = discussion({ preferences: { maxRunTokens: 50_000 }, completeTurn: async (_p, _c, _t, opts) => {
    if (!opts.maxOutputTokens) return { text: "risk review", usage: usage(40_000) };
    routes++;
    return { text: '{"nextSpeakers":["member-1"],"done":false}', usage: usage(20_000) };
  } });
  assert.deepEqual(await h.send("评估下这个方案的风险"), ["member-1"]);
  assert.equal(routes, 1);
  assert.equal(h.states.at(-1).tokensUsed, 60_000);
  assert.equal(h.states.at(-1).notice, "tokenLimit");
});

test("failed and retried attempts still spend the run token budget", async () => {
  const usage = (totalTokens) => ({ inputTokens: totalTokens, outputTokens: 0, totalTokens });
  const replies = [];
  const h = discussion({ mode: "handoff", preferences: { maxRunTokens: 50_000 }, retryDelaysMs: [0],
    completeTurn: async (_p, context, _t, opts) => {
      const speaker = context.systemPrompt.includes("陈默") ? "member-0" : "other";
      replies.push(speaker);
      if (speaker === "member-0") {
        // The provider billed this attempt before the stream failed.
        opts.onUsage?.(usage(30_000));
        throw new Error("upstream rejected the reply");
      }
      return { text: "stage done", usage: usage(30_000) };
    } });
  const senders = await h.send("ship the release plan");
  assert.equal(senders[0], "member-0");
  assert.equal(h.persisted.find((msg) => msg.senderEmployeeId === "member-0").status, "error");
  assert.equal(senders.length, 2, "the failed attempt's usage stops the third stage");
  assert.equal(h.states.at(-1).tokensUsed, 60_000);
  assert.equal(h.states.at(-1).notice, "tokenLimit");
  assert.equal(replies.length, 2);
});

test("a routing call that fails after billing still spends the run token budget", async () => {
  const usage = (totalTokens) => ({ inputTokens: totalTokens, outputTokens: 0, totalTokens });
  const h = discussion({ preferences: { maxRunTokens: 50_000 }, completeTurn: async (_p, _c, _t, opts) => {
    if (!opts.maxOutputTokens) return { text: "risk review", usage: usage(30_000) };
    opts.onUsage?.(usage(25_000));
    throw new Error("router stream reset");
  } });
  await h.send("评估下这个方案的风险");
  assert.ok(h.states.at(-1).tokensUsed >= 55_000, `tokensUsed=${h.states.at(-1).tokensUsed}`);
});

test("the router decision survives prose, fences and braces around the JSON", () => {
  const decision = { nextSpeakers: ["member-1"], reason: "架构问题", done: false, summarize: false };
  assert.deepEqual(parseRouterJsonResponse(`${JSON.stringify(decision)}\n备注：参考 {上一轮} 的讨论`), decision);
  assert.deepEqual(parseRouterJsonResponse(`说明 {草稿}\n\`\`\`json\n${JSON.stringify(decision)}\n\`\`\``), decision);
  assert.deepEqual(parseRouterJsonResponse('{"nextSpeakers":["member-1"],"reason":"用 } 和 { 分隔","done":true}'),
    { nextSpeakers: ["member-1"], reason: "用 } 和 { 分隔", done: true, summarize: false });
  assert.equal(parseRouterJsonResponse("{not json} {\"other\":1}"), null);
  assert.equal(parseRouterJsonResponse("no decision"), null);
});

test("a reply made only of memory directives fails without changing memory", async () => {
  const memoryDir = mkdtempSync(join(tmpdir(), "starai-group-mem-"));
  try {
    const h = makeMockHarness({
      members: [{ record: makeSubagent({ id: "suhe-pm", displayName: "苏禾", memoryEnabled: true }), body: "" }],
      memoryBaseDir: memoryDir,
      completeTurn: async () => ({ text: "<employee_memory>\n- 不该被记住的内容\n</employee_memory>" }),
    });
    await h.orchestrator.sendAndWait({ sessionId: groupId, text: "@苏禾 记一下" });
    const reply = h.persisted.find((m) => m.role === "assistant");
    assert.equal(reply?.status, "error");
    assert.ok(!reply.content.includes("employee_memory"));
    assert.ok(!(getEmployeeMemory("suhe-pm", memoryDir).content ?? "").includes("不该被记住的内容"));
  } finally {
    rmSync(memoryDir, { recursive: true, force: true });
  }
});

async function settled(orchestrator, id = groupId) {
  for (let i = 0; i < 1000 && orchestrator.isRunning(id); i++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(orchestrator.isRunning(id), false);
}
const userRows = (persisted) => persisted.filter((m) => m.role === "user").length;

test("a turn-limited handoff continues at the next stage without a new message", async () => {
  const h = discussion({ mode: "handoff", preferences: { maxTurns: 1 } });
  assert.deepEqual(await h.send("ship the release plan"), ["member-0"]);
  assert.equal(h.states.at(-1).notice, "turnLimit");
  assert.equal(h.states.at(-1).resumable, true);
  // A renderer that reloads now still finds the offer.
  assert.deepEqual(h.orchestrator.runStates().map((s) => [s.sessionId, s.running, s.resumable]), [[groupId, false, true]]);

  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  // A fresh one-turn budget admits the next stage only; the request is not repeated.
  assert.deepEqual(h.persisted.slice(1).map((m) => m.senderEmployeeId), ["member-0", "member-1"]);
  assert.equal(userRows(h.persisted), 1);
  assert.equal(h.persisted[2].routeMeta.round, 2);
  assert.equal(h.states.at(-1).resumable, true);

  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.deepEqual(h.persisted.slice(1).map((m) => m.senderEmployeeId), ["member-0", "member-1", "member-2"]);
  // Every stage spoke: nothing is left to continue.
  assert.ok(!h.states.at(-1).resumable);
  assert.deepEqual(h.orchestrator.runStates(), []);
  await assert.rejects(h.orchestrator.continue({ sessionId: groupId }), { errorCode: "INVALID_ARGUMENT" });
});

test("a stopped round continues with only the members that did not finish, then the summary", { timeout: 5000 }, async () => {
  const names = ["陈默", "林澈", "陆鸣"];
  const asked = [];
  let hang = true;
  const h = discussion({ mode: "parallel", maxRounds: 2, completeTurn: async (_p, context, _t, opts) => {
    const who = names.find((name) => context.systemPrompt.includes(`姓名：${name}`));
    asked.push(who);
    if (who === "陆鸣" && hang) {
      return new Promise((_resolve, reject) => opts.signal.addEventListener("abort",
        () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    }
    return { text: `${who} proposal` };
  } });
  await h.orchestrator.send({ sessionId: groupId, text: "各自出一个方案" });
  for (let i = 0; i < 400 && h.persisted.length < 3; i++) await new Promise((r) => setTimeout(r, 5));
  // A reloaded renderer sees the run that is still replying.
  assert.deepEqual(h.orchestrator.runStates().map((s) => [s.running, s.activeSpeakerIds]), [[true, ["member-2"]]]);
  assert.equal(h.orchestrator.stop(groupId), true);
  await settled(h.orchestrator);
  assert.equal(h.states.at(-1).notice, "stopped");
  assert.equal(h.states.at(-1).resumable, true);

  hang = false;
  asked.length = 0;
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  // The two finished proposals are not asked again; the lead then synthesizes all three.
  assert.deepEqual(asked, ["陆鸣", "陈默"]);
  const replies = h.persisted.filter((m) => m.role === "assistant");
  assert.deepEqual(replies.map((m) => m.routeMeta.kind), ["parallel", "parallel", "parallel", "summary"]);
  assert.equal(userRows(h.persisted), 1);
  assert.ok(!h.states.at(-1).resumable);
});

test("a new message, a changed mode or a regeneration discards the continuation", async () => {
  const h = discussion({ mode: "handoff", preferences: { maxTurns: 1 } });
  await h.send("ship the release plan");
  assert.equal(h.states.at(-1).resumable, true);
  h.session.groupConfig.mode = "parallel";
  await assert.rejects(h.orchestrator.continue({ sessionId: groupId }), { errorCode: "INVALID_ARGUMENT" });
  assert.deepEqual(h.orchestrator.runStates(), []);
  // Every renderer learns the offer was withdrawn.
  assert.equal(h.states.at(-1).resumable, false);
  assert.equal(h.states.at(-1).running, false);

  h.session.groupConfig.mode = "handoff";
  await h.send("ship the release plan");
  assert.equal(h.orchestrator.runStates().length, 1);
  await h.send("another request");
  // Only the latest request can continue.
  assert.equal(h.orchestrator.runStates().length, 1);
  const latest = h.persisted.findLast((m) => m.role === "user");
  assert.equal(latest.content, "another request");

  const reply = h.persisted.findLast((m) => m.role === "assistant");
  await h.orchestrator.regenerate({ sessionId: groupId, messageId: reply.id });
  await settled(h.orchestrator);
  assert.deepEqual(h.orchestrator.runStates(), []);
});

test("replies that only restate earlier ones end a free discussion early, without a Continue", async () => {
  // Spacing, case and punctuation do not make a reply new; short acknowledgements count only when identical.
  const point = "我们应该先把发布计划拆成三个阶段，并且每个阶段都配上回滚方案和明确的负责人。";
  assert.equal(replySimilarity(point, ` ${point.replaceAll("，", ", ")}!`), 1);
  assert.ok(replySimilarity(point, "数据库迁移要提前演练，确认备份能在十分钟内完整恢复。") < GROUP_REPETITION_SIMILARITY);
  assert.equal(replySimilarity("同意", "同意。"), 1);
  assert.equal(replySimilarity("同意这个方案", "同意"), 0);

  let routes = 0;
  const { send, states, persisted } = discussion({
    completeTurn: async (_provider, _context, _thinking, opts) => {
      if (opts.maxOutputTokens) {
        routes++;
        return { text: JSON.stringify({ nextSpeakers: [["member-1"], ["member-2"], ["member-0"]][routes - 1] ?? [], done: false }) };
      }
      return { text: routes === 1 ? point : `${point.replaceAll("，", ",")}\n` };
    },
  });
  // The second member only echoed the first: the leader closes instead of a third routed round.
  assert.deepEqual(await send("讨论一下项目风险"), ["member-1", "member-2", "member-0"]);
  assert.equal(routes, 2);
  assert.equal(persisted.at(-1).routeMeta.kind, "summary");
  assert.equal(states.at(-1).notice, "repetitive");
  assert.ok(!states.at(-1).resumable);

  // Without a round left for it, an echoing discussion simply ends.
  let late = 0;
  const short = discussion({
    maxRounds: 2,
    completeTurn: async (_provider, _context, _thinking, opts) => {
      if (opts.maxOutputTokens) return { text: JSON.stringify({ nextSpeakers: [["member-1"], ["member-2"]][late++] ?? [] }) };
      return { text: point };
    },
  });
  assert.deepEqual(await short.send("讨论一下项目风险"), ["member-1", "member-2"]);
  assert.equal(short.states.at(-1).notice, "repetitive");
});

test("code and quoted handles cannot hijack a targeted message and reach the employee verbatim", async () => {
  const h = discussion({ mode: "handoff" });
  const sample = "```java\n@Override\n```\n> @所有人 讨论一下\n`@林澈 例子`";
  assert.deepEqual(await h.send(`@陈默 请检查\n${sample}`), ["member-0"]);
  assert.ok(h.calls[0].messages[0].content.includes(sample));
  assert.equal(h.states.at(-1).notice, undefined);
});

test("a Markdown decision with options pauses the first handoff speaker until the user answers", async () => {
  const question = "**你想怎么处理 Taylor Swift 的歌？**\n\n- **选第一首** — 转折清楚\n- **选第二首** — 节奏强\n- 加入候选清单\n- 直接出 Word 方案文档";
  const prompts = [];
  const h = discussion({ mode: "handoff", names: ["洛音", "江律"], completeTurn: async (_p, ctx) => {
    prompts.push(ctx.systemPrompt);
    return { text: prompts.length === 1 ? `我的建议如下。\n\n${question}` : "stage done" };
  } });
  assert.deepEqual(await h.send("有 Taylor Swift 的歌曲吗"), ["member-0"]);
  assert.equal(h.states.at(-1).notice, "awaitingUser");
  assert.deepEqual(h.states.at(-1).awaitingSpeakerIds, ["member-0"]);
  assert.ok(!h.states.at(-1).resumable);
  assert.deepEqual(await h.send("选第一首"), ["member-0", "member-1"]);
  assert.match(prompts[1], /user answered your question/i);
});

test("mixed file formats keep text, references and history distinct without consuming text slots for binaries", async t => {
  const { dataDir } = screenshot(t);
  const types = ["pdf", "docx", "xlsx", "pptx", "zip", "MOV", "mp4", "psd"];
  const texts = ["md", "csv", "json", "srt", "ts", "svg"];
  const files = await saveComposerPasteFiles(dataDir, groupId, [
    ...types.map(ext => ({ name: `sample.${ext}`, data: Buffer.from("NEVER_INLINE_BINARY") })),
    ...texts.map(ext => ({ name: `note.${ext}`, data: Buffer.from(`excerpt-${ext}!`) })),
    { name: "over.txt", data: Buffer.from("OVER_BUDGET") },
  ]);
  const external = join(dataDir, "outside.md");
  writeFileSync(external, "NEVER_READ_EXTERNAL");
  const local = await referenceComposerFiles(dataDir, groupId, null, [external]);
  const h = discussion({ dataDir });
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: "@陈默", attachments: [...local, ...files] });
  const current = h.calls[0].messages[0].content;
  for (const ext of texts) assert.ok(current.includes(`excerpt-${ext}!`), ext);
  for (const file of [...local, ...files.slice(0, types.length), files.at(-1)]) assert.ok(current.includes(file.path), file.name);
  assert.doesNotMatch(current, /file unavailable|NEVER_|OVER_BUDGET/);
  assert.deepEqual(h.persisted[1].routeMeta.warnings, ["excerptLimited"]);
  await h.send("@陈默 接着做");
  const history = h.calls.at(-1).messages[0].content;
  assert.match(history, /Earlier file reference/);
  assert.doesNotMatch(history, /file unavailable|NEVER_|excerpt-md!|OVER_BUDGET/);
});

test("a member that asks the user pauses the group, and an unaddressed answer goes back to that member", async () => {
  assert.ok(asksGroupUser("需要确认平台。\n@用户 先支持 iOS 还是 Android？"));
  assert.ok(asksGroupUser("Need a decision.\n@User, which platform first?"));
  assert.ok(!asksGroupUser("@用户 先回答这个\n然后我们继续"));
  assert.ok(!asksGroupUser("@用户名 你好"));
  // A member actually called 用户 receives a handoff instead.
  assert.ok(!asksGroupUser("@用户 接着做", [{ id: "m", name: "m", displayName: "用户" }]));

  let routes = 0;
  let asked = false;
  const { send, states, persisted } = discussion({
    completeTurn: async (_provider, context, _thinking, opts) => {
      if (opts.maxOutputTokens) {
        routes++;
        return { text: JSON.stringify({ nextSpeakers: ["member-1"], done: false }) };
      }
      if (context.systemPrompt.includes("姓名：林澈") && !asked) {
        asked = true;
        return { text: "目标平台决定了排期。\n@用户 先支持 iOS 还是 Android？" };
      }
      return { text: `reply-${persisted.length}` };
    },
  });
  // Nobody else is routed after the question, and nothing is offered to continue.
  assert.deepEqual(await send("帮我排一下移动端的开发计划"), ["member-1"]);
  assert.equal(routes, 1);
  assert.equal(states.at(-1).notice, "awaitingUser");
  assert.deepEqual(states.at(-1).awaitingSpeakerIds, ["member-1"]);
  assert.ok(!states.at(-1).resumable);
  assert.ok(!states.at(-1).skippedSpeakerIds?.length);

  // The answer returns to the asker without a routing call.
  assert.deepEqual(await send("先做 iOS"), ["member-1"]);
  assert.equal(routes, 1);
  assert.notEqual(states.at(-1).notice, "awaitingUser");

  // Once answered, the next request is routed normally again.
  await send("再评估一下测试工作量");
  assert.ok(routes >= 2);

  // A mention still reaches whoever was named, even while someone waits.
  asked = false;
  await send("那桌面端呢");
  assert.equal(states.at(-1).notice, "awaitingUser");
  assert.deepEqual(await send("@陈默 你怎么看"), ["member-0"]);
});

const designTransfer = "**交接**\n- 待办：按方向 A 实现单文件 HTML+SVG\n- 交接对象：@陈默\n\n视觉方向已确认完毕，是否现在请 @陈默 开始实现代码？";

test("a short approval dispatches only the proposed owner, even before the asker in roster order", async () => {
  for (const reply of ["开始吧", "可以", "好的。", "继续！", "就这样做", "Go ahead."]) {
    const contexts = [];
    const h = discussion({ mode: "handoff", completeTurn: async (_p, ctx) => {
      contexts.push(ctx);
      return { text: contexts.length === 2 ? designTransfer : "done" };
    } });
    assert.deepEqual(await h.send("确定方案"), ["member-0", "member-1"]);
    assert.equal(h.states.at(-1).notice, "awaitingUser");
    assert.ok(!h.states.at(-1).resumable);
    assert.deepEqual(await h.send(reply), ["member-0"], reply);
    assert.equal(h.persisted.at(-1).routeMeta.brief, false);
    assert.match(JSON.stringify(contexts.at(-1).messages), /HTML\+SVG/);
    assert.equal(h.states.at(-1).notice, undefined);
    assert.ok(!h.states.at(-1).skippedSpeakerIds?.length);
    assert.ok(!h.states.at(-1).resumable);
  }
});

test("a declined, qualified or readdressed proposal never starts the proposed work", async () => {
  for (const answer of ["先别做", "可以？", "好的，但先改配色", "@陆鸣 看下方案"]) {
    const h = discussion({ mode: "handoff", completeTurn: async () => ({ text: h.persisted.length === 1 ? designTransfer : "已记录" }) });
    await h.send("@林澈 评估");
    assert.deepEqual(await h.send(answer), [answer.startsWith("@") ? "member-2" : "member-1"], answer);
    if (!answer.startsWith("@")) assert.equal(h.persisted.at(-1).routeMeta.brief, true);
  }
});

test("unavailable or ambiguous recipients never turn approval into an open task", async () => {
  for (const names of [["陈默", "林澈", "陈默"], ["陈默", "林澈", "苏禾"], ["田源", "林澈", "苏禾"]]) {
    const h = discussion({ mode: "handoff", names, completeTurn: async () => ({ text: designTransfer }) });
    await h.send("@林澈 评估");
    if (names[0] === "陈默" && names[2] !== "陈默") h.session.groupConfig.mutedIds = ["member-0"];
    assert.deepEqual(await h.send("开始吧"), [], names.join());
    assert.equal(h.states.at(-1).notice, "noTargets");
  }
});

test("a prefaced retry question stops the handoff without a continuation or a skipped notice", async () => {
  const h = discussion({ mode: "handoff", preferences: { maxTurns: 1 }, completeTurn: async () => ({
    text: "我没有改动任何内容——需要我直接重试同样的写入，还是你先在本地确认一下这条拦截规则再告诉我怎么处理？",
  }) });
  assert.deepEqual(await h.send("做个页面"), ["member-0"]);
  assert.equal(h.states.at(-1).notice, "awaitingUser");
  assert.ok(!h.states.at(-1).resumable && !h.states.at(-1).skippedSpeakerIds?.length);
});

test("a clear single-discipline task or direct baton skips unrelated stages and finishes", async () => {
  const h = discussion({ mode: "handoff" });
  assert.deepEqual(await h.send("编写 Python 代码"), ["member-0"]);
  assert.equal(h.persisted.at(-1).routeMeta.brief, false);
  let first = true;
  const relay = discussion({ mode: "handoff", completeTurn: async () => {
    const text = first ? "需求已清晰。\n@陆鸣 接棒" : "完成";
    first = false;
    return { text };
  } });
  assert.deepEqual(await relay.send("推进项目"), ["member-0", "member-2"]);
  assert.equal(relay.states.at(-1).notice, undefined);
});

test("Flash supervises a bare Handoff mention after an in-place retry of the failed tail", async () => {
  const calls = [];
  const h = supervisedHandoff({ respond: async ctx => {
    calls.push(ctx);
    if (calls.length === 1) throw Object.assign(new Error("interrupted"), { errorCode: "STREAM_FAILED" });
    return { text: calls.length === 2 ? "Art sheet ready.\n\n@陈默 接棒" : "Verified." };
  }, decide: n => n === 1 ? { action: "blocked" } : n === 2 ? { action: "continue", next: "member-3" } : { action: "done" } });
  h.persisted.push({ id: "goal", role: "user", content: "Render the agreed video and verify the output." },
    { id: "brief", role: "assistant", senderEmployeeId: "member-0", status: "complete", content: "Source checked.\n@唐粒 接棒" });
  await h.send("@唐粒");
  const target = h.persisted.at(-1);
  assert.equal(target.status, "error");
  assert.equal(target.routeMeta.kind, "mention");
  const before = h.events.length;
  await h.orchestrator.regenerate({ sessionId: groupId, messageId: target.id });
  await settled(h.orchestrator);
  assert.deepEqual(h.persisted.slice(2).map(m => m.senderEmployeeId ?? m.role), ["user", "member-2", "member-3"]);
  assert.equal(h.persisted[3].id, target.id);
  assert.equal(h.persisted[3].status, "complete");
  assert.equal(h.persisted[4].routeMeta.round, 2);
  assert.match(JSON.stringify(calls[2].messages), /Art sheet ready/);
  assert.equal(calls.length, 3);
  const review = JSON.stringify(h.reviews[1].ctx.messages);
  for (const value of ["Render the agreed video", "Source checked", "Art sheet ready", "member-3"]) assert.ok(review.includes(value), value);
  const events = h.events.slice(before).map(e => e.event);
  assert.equal(events.filter(e => e.type === "agent_start").length, 1);
  assert.deepEqual(events.filter(e => e.type === "agent_end").map(e => e.messageIds), [h.persisted.slice(3).map(m => m.id)]);
  // The retry preserved the original production goal; a bare "Verified" is not an export receipt.
  assert.equal(h.states.at(-1).notice, "reviewPending");
  assert.equal(h.states.at(-1).reviewIssue, "delivery");
  assert.equal(h.states.at(-1).turnsStarted, 2);
});

test("a Handoff cue submits the worker's suggestion for review, including dropped batons", async () => {
  for (const [cue, verdict, expected] of [["@唐粒", { action: "continue", next: "member-1" }, ["member-2", "member-1"]],
    ["@唐粒 继续", { action: "recover", next: "member-3" }, ["member-2", "member-3"]],
    ["@{member-2} 接棒", { action: "wait" }, ["member-2"]], ["@唐粒", { action: "done" }, ["member-2"]]]) {
    let calls = 0;
    const h = supervisedHandoff({ respond: async () => ({ text: ++calls === 1
      ? verdict.action === "recover" ? "Rendering still needed." : verdict.action === "wait"
        ? "Need your approval before rendering." : "Sheet ready.\n@陈默 接棒" : "Done." }),
      decide: n => n === 1 ? verdict : { action: "done" } });
    h.persisted.push({ id: "goal", role: "user", content: "Build the agreed deliverable." });
    assert.deepEqual(await h.send(cue), expected, cue);
    assert.equal(h.reviews.length, expected.length);
    assert.equal(h.states.at(-1).notice, verdict.action === "wait" ? "awaitingUser" : undefined);
  }
});

function missingArt(h) {
  // These routing fixtures deliver text, not a rendered movie. Test actual video evidence separately.
  h.persisted.push({ id: "goal", role: "user", status: "complete", content: "Produce the final video script and verify it." },
    { id: "art-cue", role: "user", status: "complete", content: "@唐粒" },
    { id: "art", role: "assistant", status: "complete", senderEmployeeId: "member-2", content: "Palette agreed.\n@陈默 接棒" });
}
const engineeringDelivery = "Importer verified. " + "Completed check. ".repeat(120) + "Missing: pixel data from art and an internal director review.";

test("a dropped relay accepts one exact eligible handle but not duplicate or ambiguous alternatives", async () => {
  for (const next of ["@唐粒", "唐粒", "@{member-2}", "member-2"]) {
    const h = supervisedHandoff({ respond: async () => ({ text: engineeringDelivery }),
      decide: n => n === 1 ? { action: "continue", next } : { action: "done" } });
    missingArt(h);
    assert.deepEqual(await h.send("@陈默"), ["member-3", "member-2"], next);
    assert.equal(h.reviews.length, 2);
  }
  for (const next of ["唐粒", "@陈默", "@洛音 @唐粒", "@所有人", "member-9"]) {
    const h = supervisedHandoff({ names: ["唐粒", "洛音", "唐粒", "陈默"], respond: async () => ({ text: engineeringDelivery }),
      decide: () => ({ action: "continue", next }) });
    h.persisted.push({ id: "goal", role: "user", content: "Produce the video." });
    assert.deepEqual(await h.send("@陈默"), ["member-3"]);
    assert.equal(h.states.at(-1).notice, "reviewPending");
  }
});

test("a dropped relay repairs an unusable review once with evidence, never a second worker attempt", async () => {
  const decisions = [], speakers = [];
  const h = supervisedHandoff({ recordDecision: (_id, event) => decisions.push(event),
    respond: async ctx => { speakers.push(ctx); return { text: speakers.length === 1 ? engineeringDelivery : "Art delivered." }; },
    decide: n => n === 1 ? { action: "continue", next: "unknown-private-name" } : n === 2
      ? { action: "recover", next: "member-2" } : { action: "done" } });
  missingArt(h);
  assert.deepEqual(await h.send("@陈默"), ["member-3", "member-2"]);
  assert.equal(speakers.length, 2);
  assert.equal(h.reviews.length, 3);
  const repair = h.reviews[1].ctx;
  assert.ok(!repair.tools?.length && contextCost(repair) <= 6000);
  for (const phrase of ["Produce the final video", "Palette agreed", "Missing: pixel data"]) assert.ok(JSON.stringify(repair.messages).includes(phrase));
  assert.match(repair.systemPrompt, /internal/i);
  assert.doesNotMatch(JSON.stringify([repair, decisions]), /unknown-private-name/);
  assert.deepEqual(decisions.map(d => d.result), ["fallback", "recover", "done"]);
  assert.equal(decisions[0].issue, "recipient");
  assert.equal(decisions[1].correction, true);
});

test("a dropped relay keeps failed supervision visible and Continue reviews only the same delivery", async () => {
  for (const failure of ["malformed", "transport", "unavailable"]) {
    let ready = false;
    const decisions = [];
    const h = supervisedHandoff({ recordDecision: (_id, event) => decisions.push(event),
      respond: async () => ({ text: engineeringDelivery }),
      ...(failure === "unavailable" ? { resolveDecisionPin: async () => ready ? { providerId: "starai", modelId: "deepseek-v4.1-flash" } : undefined } : {}),
      decide: () => {
        if (ready) return { action: "done" };
        if (failure === "transport") throw new Error("private failure");
        return "not an action";
      } });
    missingArt(h);
    assert.deepEqual(await h.send("@陈默"), ["member-3"]);
    const ids = h.persisted.map(m => m.id);
    assert.equal(h.states.at(-1).notice, "reviewPending", failure);
    assert.equal(h.orchestrator.runStates()[0].resumable, true);
    assert.equal(h.reviews.length, failure === "malformed" ? 2 : failure === "transport" ? 1 : 0);
    assert.doesNotMatch(JSON.stringify(decisions), /private failure/);
    ready = true;
    await h.orchestrator.continue({ sessionId: groupId });
    await settled(h.orchestrator);
    assert.deepEqual(h.persisted.map(m => m.id), ids);
    assert.deepEqual(h.events.at(-1).event, { type: "agent_end", messageIds: [] });
    assert.equal(h.states.at(-1).notice, undefined);
    assert.deepEqual(h.orchestrator.runStates(), []);
  }
});

test("a dropped relay respects Stop, token caps, changed settings and explicit questions during repair", async () => {
  for (const scenario of ["stop", "budget", "change", "question"]) {
    const h = supervisedHandoff({ preferences: { maxRunTokens: 50_000 },
      respond: async () => ({ text: scenario === "question" ? "@用户 请授权继续吗？" : engineeringDelivery }),
      decide: (n, _ctx, opts) => {
        if (scenario === "budget") opts.onUsage({ inputTokens: 50_000, outputTokens: 0, totalTokens: 50_000 });
        if (scenario === "change") h.orchestrator.configChanged(groupId, { ...h.session.groupConfig, mutedIds: ["member-2"] });
        if (scenario === "stop" && n === 2) h.orchestrator.stop(groupId);
        return n === 1 ? { action: "continue", next: "member-3" } : { action: "continue", next: "member-2" };
      } });
    missingArt(h);
    assert.deepEqual(await h.send("@陈默"), ["member-3"]);
    assert.equal(h.reviews.length, scenario === "question" ? 0 : scenario === "stop" ? 2 : 1);
    assert.equal(h.states.at(-1).notice, { question: "awaitingUser", stop: "stopped", budget: "tokenLimit" }[scenario]);
    if (scenario === "budget") assert.ok(h.states.at(-1).resumable);
  }
});

test("an explicit resume handoff rechecks a prior cue delivery before any employee after restart", async () => {
  for (const action of ["continue", "done", "wait", "invalid"]) {
    const h = supervisedHandoff({ respond: async () => ({ text: "Pixel data delivered." }),
      decide: n => action === "invalid" ? {} : n > 1 ? { action: "done" } : action === "continue"
        ? { action, next: "member-2" } : { action } });
    missingArt(h);
    h.persisted.push({ id: "manual", role: "user", content: "@陈默", status: "complete" },
      { id: "delivered", role: "assistant", senderEmployeeId: "member-3", status: "complete", content: engineeringDelivery,
        routeMeta: { kind: "mention", round: 1, maxRounds: 4 } });
    assert.deepEqual(h.orchestrator.runStates(), []);
    assert.deepEqual(await h.send("继续接力"), action === "continue" ? ["member-2"] : [], action);
    const ctx = h.reviews[0].ctx;
    assert.match(JSON.stringify(ctx.messages), /Missing: pixel data/);
    assert.match(JSON.stringify(ctx.messages), /Produce the final video/);
    assert.equal(h.states.at(-1).notice, action === "invalid" ? "reviewPending" : undefined);
    if (action === "wait") assert.equal(h.reviews.length, 2, "internal dependency requires correction");
    if (action === "invalid") {
      await h.orchestrator.continue({ sessionId: groupId });
      await settled(h.orchestrator);
      assert.equal(h.persisted.length, 6);
      assert.equal(h.states.at(-1).resumable, true);
    }
  }
});

test("an explicit resume handoff cannot override questions, failed replies or a restricted audience", async () => {
  for (const variant of ["question", "direct", "muted", "failed", "aborted", "no goal", "mentions"]) {
    const h = supervisedHandoff({ respond: async () => ({ text: "Unexpected" }), decide: () => ({ action: "continue", next: "member-1" }),
      mutedIds: variant === "muted" ? ["member-3"] : [], preferences: { replyPolicy: variant === "mentions" ? "mentions" : "smart" } });
    if (variant !== "no goal") missingArt(h);
    h.persisted.push({ id: "cue", role: "user", content: variant === "direct" ? "@陈默 只要你回答" : "@陈默", status: "complete" },
      { id: "reply", role: "assistant", senderEmployeeId: "member-3", status: variant === "failed" ? "error" : variant === "aborted" ? "aborted" : "complete",
        content: variant === "question" ? "@用户 是否允许付费？" : engineeringDelivery, routeMeta: { kind: "mention", round: 1 } });
    assert.deepEqual(await h.send("继续接力"), [], variant);
    assert.equal(h.reviews.length, 0, variant);
    assert.equal(h.states.at(-1).notice, variant === "question" ? "awaitingUser" : "noTargets");
  }
});

test("a dropped relay cannot turn a stale confirmation into a new assignment", async () => {
  const h = supervisedHandoff({ respond: async () => ({ text: "Pending your decision on delivery." }),
    decide: () => ({ action: "wait", owner: "member-3" }) });
  missingArt(h);
  assert.deepEqual(await h.send("@陈默"), ["member-3"]);
  assert.deepEqual(await h.send("继续接力"), []);
  assert.equal(h.states.at(-1).notice, "awaitingUser");
  assert.deepEqual(await h.send("先不要执行"), ["member-3"]);
  assert.equal(h.reviews.length, 1);
});

test("a Handoff cue falls back to a fresh baton across a budget cut without inviting the whole group", async () => {
  const replies = ["Art ready.\n@陈默 接棒", "Verified."];
  const h = discussion({ mode: "handoff", names: ["洛音", "江律", "唐粒", "陈默"], preferences: { maxTurns: 1 },
    completeTurn: async () => ({ text: replies.shift() }) });
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: "@唐粒", mentionedEmployeeIds: ["member-2"] });
  assert.equal(h.states.at(-1).notice, "turnLimit");
  assert.equal(h.states.at(-1).resumable, true);
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.deepEqual(h.persisted.slice(1).map(m => m.senderEmployeeId), ["member-2", "member-3"]);
  assert.ok(!h.states.at(-1).resumable);
});

test("a Handoff cue cannot reopen a historical reply, overrule a question or override a restricted audience", async () => {
  const baton = "Art ready.\n@陈默 接棒";
  for (const [text, reply, notice] of [["@唐粒", "Done."], ["@唐粒", "@陈默"], ["@唐粒", "> @陈默 接棒"],
    ["@唐粒", "@用户 现在继续吗？", "awaitingUser"], ["@唐粒", "@不存在 接棒", "noTargets"],
    ["@唐粒 只要你回答", baton], ["@唐粒 核对色板，不要转交", baton]]) {
    const h = discussion({ mode: "handoff", names: ["唐粒", "陈默"], completeTurn: async () => ({ text: reply }) });
    assert.deepEqual(await h.send(text), ["member-0"], text);
    assert.equal(h.states.at(-1).notice, notice);
  }
  const h = discussion({ mode: "handoff", names: ["唐粒", "陈默", "江律"], completeTurn: async () => ({ text: baton }) });
  assert.deepEqual(await h.send("@唐粒"), ["member-0", "member-1"]);
  assert.equal(h.states.at(-1).notice, "noTargets");
  h.persisted[1].status = "error";
  await h.orchestrator.regenerate({ sessionId: groupId, messageId: h.persisted[1].id });
  await settled(h.orchestrator);
  assert.equal(h.persisted.length, 3);
});

function failedCue(h) {
  const target = { id: "failed", role: "assistant", status: "error", content: "⚠️", senderEmployeeId: "member-2",
    turnId: "group-run:retry", routeMeta: { kind: "mention", round: 1, maxRounds: 4, failure: "interrupted" } };
  h.persisted.push({ id: "goal", role: "user", content: "Export and verify the video." },
    { id: "request", role: "user", content: "@唐粒 继续" }, target);
  return target;
}

test("failed cue rewrites restore the original on error, upstream abort or Stop, with no peer or resume", async () => {
  for (const reason of ["error", "upstream", "stop"]) {
    const h = supervisedHandoff({ respond: async (_ctx, opts) => {
      opts.onText("partial draft");
      if (reason === "stop") h.orchestrator.stop(groupId);
      if (reason !== "error") throw new DOMException("interrupted", "AbortError");
      throw new Error("fixture failure");
    }, decide: () => ({ action: "continue", next: "member-3" }) });
    const target = failedCue(h);
    await h.orchestrator.regenerate({ sessionId: groupId, messageId: target.id });
    await settled(h.orchestrator);
    assert.equal(h.persisted.at(-1), target);
    assert.equal(h.events.findLast(e => e.event.type === "message_end").event.message, target);
    assert.deepEqual(h.events.filter(e => e.event.type === "agent_end").map(e => e.event.messageIds), [[]]);
    assert.equal(h.reviews.length, 0);
    assert.equal(h.states.at(-1).notice, reason === "stop" ? "stopped" : "regenerateFailed", reason);
    assert.deepEqual(h.orchestrator.runStates(), []);
  }
});

test("successful, stopped, non-tail and intervening cue replies remain single-message rewrites", async () => {
  for (const variant of ["complete", "aborted", "page", "another reply", "directed task"]) {
    const h = supervisedHandoff({ respond: async () => ({ text: "Sheet ready.\n@陈默 接棒" }),
      decide: () => ({ action: "continue", next: "member-3" }) });
    const target = failedCue(h);
    if (variant === "page") h.session.hasMoreAfter = true;
    else if (variant === "another reply") h.persisted.splice(-1, 0, { id: "peer", role: "assistant", content: "done", status: "complete" });
    else if (variant === "directed task") h.persisted[1].content = "@唐粒 核对色板";
    else target.status = variant;
    const ids = h.persisted.map(m => m.id);
    await h.orchestrator.regenerate({ sessionId: groupId, messageId: target.id });
    await settled(h.orchestrator);
    assert.deepEqual(h.persisted.map(m => m.id), ids, variant);
    assert.equal(h.persisted.at(-1).status, "complete");
    assert.equal(h.reviews.length, 0, variant);
    assert.equal(h.states.at(-1).turnsStarted, 1);
  }
});

test("a cue review deferred by a turn or token limit runs before a peer on explicit Continue", async () => {
  for (const limit of ["turnLimit", "tokenLimit"]) {
    let workers = 0;
    const h = supervisedHandoff({ preferences: limit === "turnLimit" ? { maxTurns: 1 } : { maxRunTokens: 50_000 },
      respond: async () => ++workers === 1 ? { text: "Art ready.\n@陈默 接棒", usage: { inputTokens: 50_000, outputTokens: 0, totalTokens: 50_000 } }
        : { text: "Audio verified." }, decide: n => n === 1 ? { action: "continue", next: "member-1" } : { action: "done" } });
    const target = failedCue(h);
    await h.orchestrator.regenerate({ sessionId: groupId, messageId: target.id });
    await settled(h.orchestrator);
    assert.equal(h.reviews.length, 0);
    assert.equal(h.states.at(-1).notice, limit);
    assert.equal(h.states.at(-1).resumable, true);
    await h.orchestrator.continue({ sessionId: groupId });
    await settled(h.orchestrator);
    assert.equal(h.persisted.at(-1).senderEmployeeId, "member-1", limit);
    assert.equal(h.persisted.at(-1).routeMeta.round, 2);
    assert.equal(workers, 2);
    assert.equal(userRows(h.persisted), 2);
    assert.match(JSON.stringify(h.reviews[0].ctx.messages), /Export and verify/);
  }
});

test("deferred review can wait without a baton and never reviews a stale tail", async () => {
  for (const stale of [true, false]) {
    const h = supervisedHandoff({ preferences: { maxTurns: 1 }, respond: async () => ({ text: "Need your palette choice." }),
      decide: () => ({ action: "wait", owner: "member-2" }) });
    h.persisted.push({ id: "goal", role: "user", content: "Render the video." });
    assert.deepEqual(await h.send("@唐粒"), ["member-2"]);
    assert.equal(h.states.at(-1).resumable, true);
    if (stale) {
      h.persisted.push({ id: "other", role: "assistant", status: "complete", content: "Unrelated reply." });
      await assert.rejects(h.orchestrator.continue({ sessionId: groupId }), { errorCode: "INVALID_ARGUMENT" });
      assert.equal(h.reviews.length, 0);
    } else {
      await h.orchestrator.continue({ sessionId: groupId });
      await settled(h.orchestrator);
      assert.equal(h.persisted.length, 3);
      assert.equal(h.reviews.length, 1);
      assert.equal(h.states.at(-1).notice, "awaitingUser");
      assert.deepEqual(h.states.at(-1).awaitingSpeakerIds, ["member-2"]);
    }
    assert.deepEqual(h.orchestrator.runStates(), []);
  }
});

test("a delayed cue decision cannot start a peer after Stop or a roster change", async () => {
  for (const stop of [true, false]) {
    const h = supervisedHandoff({ respond: async () => ({ text: "Art ready.\n@陈默 接棒" }), decide: () => {
      if (stop) h.orchestrator.stop(groupId);
      else h.orchestrator.configChanged(groupId, { ...h.session.groupConfig, mutedIds: ["member-3"] });
      return { action: "continue", next: "member-3" };
    } });
    const target = failedCue(h);
    await h.orchestrator.regenerate({ sessionId: groupId, messageId: target.id });
    await settled(h.orchestrator);
    assert.equal(h.reviews.length, 1);
    assert.equal(h.persisted.length, 3);
    assert.equal(h.persisted.at(-1).status, "complete");
    if (stop) assert.equal(h.states.at(-1).notice, "stopped");
    else assert.deepEqual(h.orchestrator.runStates(), []);
  }
});

test("restricted audiences and pending choices cannot expand a Handoff mention", async () => {
  for (const [text, options, expected] of [["@唐粒 @江律", {}, ["member-2", "member-1"]],
    ["@唐粒", { preferences: { replyPolicy: "mentions" } }, ["member-2"]], ["@唐粒", { mutedIds: ["member-2"] }, []],
    ["@唐粒", { mutedIds: ["member-3"] }, ["member-2"]], ["@唐粒 继续", { waiting: true }, ["member-2"]]]) {
    const h = supervisedHandoff({ ...options, respond: async () => ({ text: "Sheet ready.\n@陈默 接棒" }),
      decide: () => ({ action: "continue", next: "member-0" }) });
    if (options.waiting) h.persisted.push({ id: "ask", role: "assistant", senderEmployeeId: "member-1", status: "complete",
      content: "@用户 请选择颜色？" });
    assert.deepEqual(await h.send(text), expected, text);
    assert.equal(h.reviews.length, 0);
  }
});

test("a named Handoff task starts with its addressee and reviews both text and protocol transfers", async () => {
  const responses = [
    { text: "Art specs ready.\n\n@沈言 接棒" },
    { text: "Frame timings ready.", protocolSignals: { handoff: { targetId: "member-0", summary: "Implement" } } },
    { text: "Changes verified." },
  ];
  const h = supervisedHandoff({ names: ["陈默", "沈言", "唐粒"], preferences: { continuousHandoff: true },
    respond: async () => responses.shift(),
    decide: n => [{ action: "continue", next: "member-1" }, { action: "continue", next: "member-0" }, { action: "done" }][n - 1] });
  h.persisted.push({ id: "prior", role: "user", content: "Earlier goal" },
    { id: "ask", role: "assistant", status: "complete", senderEmployeeId: "member-1",
      content: "@用户 请确认格式和时间，并告知是否现在请 @唐粒 接手补充开场规格？" });
  const text = "蓝色标题 + 简短的开场音效。 @唐粒";
  await h.orchestrator.sendAndWait({ sessionId: groupId, text, mentionedEmployeeIds: ["member-2"] });
  assert.deepEqual(h.persisted.slice(3).map(m => [m.senderEmployeeId, m.routeMeta.round]),
    [["member-2", 1], ["member-1", 2], ["member-0", 3]]);
  assert.deepEqual(h.reviews.map(r => supervisorState(r).suggested), ["member-1", "member-0", undefined]);
  assert.match(JSON.stringify(h.reviews[0].ctx.messages), /蓝色标题/);
  assert.doesNotMatch(JSON.stringify(h.reviews[0].ctx.messages), /Earlier goal/);
  assert.equal(h.states.at(-1).notice, undefined);
  assert.equal(h.states.at(-1).turnsStarted, 3);
});

test("a named Handoff task requires a deliberate transfer, an eligible peer and no audience restriction", async () => {
  for (const [text, reply, notice] of [
    ["@唐粒 核对色板", "Verified."], ["@唐粒 核对色板", "> @陈默 接棒"], ["@唐粒 核对色板", "@陈默"],
    ["@唐粒 核对色板", "@缺席 接棒", "noTargets"], ["@唐粒 核对色板", "@用户 请选择色板？", "awaitingUser"],
    ["只让 @唐粒 回复", "@陈默 接棒"], ["@唐粒 仅限唐粒处理", "@陈默 接棒"],
    ["@唐粒 不要接力", "@陈默 接棒"], ["@唐粒 請勿轉交", "@陈默 接棒"],
    ["@唐粒 review alone, do not delegate", "@陈默 接棒"], ["@唐粒 review, no handoff", "@陈默 接棒"],
    ["@唐粒 你一个人完成", "@陈默 接棒"], ["@唐粒 handle this alone", "@陈默 接棒"],
    ["@唐粒 独立完成，不要交给其他人", "@陈默 接棒"], ["@唐粒 仅限本人处理", "@陈默 接棒"],
    ["@唐粒 @不存在 核对", "@陈默 接棒", "skippedTargets"],
  ]) {
    const h = supervisedHandoff({ preferences: { continuousHandoff: true }, respond: async () => ({ text: reply }),
      decide: () => ({ action: "continue", next: "member-3" }) });
    assert.deepEqual(await h.send(text), ["member-2"], `${text} → ${reply}`);
    assert.equal(h.states.at(-1).notice, notice, text);
    assert.equal(h.reviews.length, 0, text);
  }
});

test("a named Handoff task respects the speaker budget and a pending transfer decision", async () => {
  const replies = ["Ready.\n@陈默 接棒", "Reviewed."];
  const h = discussion({ mode: "handoff", names: ["唐粒", "陈默"], preferences: { maxTurns: 1 },
    completeTurn: async () => ({ text: replies.shift() }) });
  assert.deepEqual(await h.send("@唐粒 核对色板"), ["member-0"]);
  assert.equal(h.states.at(-1).notice, "turnLimit");
  assert.equal(h.states.at(-1).resumable, true);
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.deepEqual(h.persisted.slice(1).map(m => m.senderEmployeeId), ["member-0", "member-1"]);
  const pending = supervisedHandoff({ respond: async () => ({ text: "Ready.\n@陈默 接棒" }),
    decide: () => ({ action: "continue", next: "member-3" }) });
  pending.persisted.push({ id: "ask", role: "assistant", senderEmployeeId: "member-1", status: "complete",
    content: "@用户 是否现在请 @陈默 开始实现？" });
  assert.deepEqual(await pending.send("@唐粒 先核对色板"), ["member-2"]);
  assert.equal(pending.reviews.length, 0);
});

test("a named Handoff task pauses on unavailable supervision and Continue reviews without replay", async () => {
  let ready = false;
  const h = supervisedHandoff({ preferences: { continuousHandoff: true },
    respond: async () => ({ text: ready ? "Reviewed." : "Ready.\n@陈默 接棒" }),
    decide: n => {
      if (!ready) throw Error("offline");
      return n === 2 ? { action: "continue", next: "member-3" } : { action: "done" };
    } });
  assert.deepEqual(await h.send("@唐粒 核对色板"), ["member-2"]);
  assert.equal(h.states.at(-1).notice, "reviewPending");
  assert.equal(h.states.at(-1).reviewIssue, "unavailable");
  assert.equal(h.states.at(-1).resumable, true);
  ready = true;
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.deepEqual(h.persisted.slice(1).map(m => m.senderEmployeeId), ["member-2", "member-3"]);
  assert.equal(h.states.at(-1).notice, undefined);
});

test("a baton recipient can pass to a fresh specialist, including across a turn limit", async () => {
  for (const maxTurns of [12, 2]) {
    const replies = ["Brief ready.\n@江律 接棒", "Timing sheet ready.\n@陈默 接棒", "Analysis complete."];
    const h = discussion({ mode: "handoff", names: ["洛音", "江律", "唐粒", "陈默"], preferences: { maxTurns },
      completeTurn: async () => ({ text: replies.shift() }) });
    await h.send("开始制作");
    if (maxTurns === 2) {
      assert.equal(h.states.at(-1).notice, "turnLimit");
      assert.ok(h.states.at(-1).resumable);
      await h.orchestrator.continue({ sessionId: groupId });
      await settled(h.orchestrator);
    }
    assert.deepEqual(h.persisted.slice(1).map(m => m.senderEmployeeId), ["member-0", "member-1", "member-3"]);
    assert.equal(h.states.at(-1).notice, undefined);
    assert.ok(!h.states.at(-1).resumable);
  }
});

test("a relay cannot loop back but a new named task can hand off to a fresh specialist", async () => {
  const replies = ["@江律 接棒", "@洛音 接棒", "@陈默 接棒"];
  const h = discussion({ mode: "handoff", names: ["洛音", "江律", "陈默"],
    completeTurn: async () => ({ text: replies.shift() }) });
  assert.deepEqual(await h.send("开始制作"), ["member-0", "member-1"]);
  assert.equal(h.states.at(-1).notice, "reviewPending");
  assert.equal(h.states.at(-1).resumable, true);
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.equal(h.persisted.length, 3); // No supervisor grant: no loop, including on Continue.
  replies.push("Verified.");
  assert.deepEqual(await h.send("@江律 核对结果"), ["member-1", "member-2"]);
});

test("a handoff pipeline paused by a question resumes at the asking stage", async () => {
  let asked = false;
  const { send, states } = discussion({
    mode: "handoff",
    completeTurn: async (_provider, context) => {
      if (context.systemPrompt.includes("姓名：林澈") && !asked) {
        asked = true;
        return { text: "需要确认上线日期。\n@用户 计划哪天发布？" };
      }
      return { text: "stage done" };
    },
  });
  assert.deepEqual(await send("制定发布计划"), ["member-0", "member-1"]);
  assert.equal(states.at(-1).notice, "awaitingUser");
  assert.ok(!states.at(-1).skippedSpeakerIds?.length);

  // The first stage is not repeated, and earlier stages are not reported as skipped.
  assert.deepEqual(await send("两周后"), ["member-1", "member-2"]);
  assert.ok(!states.at(-1).skippedSpeakerIds?.length);
  assert.equal(states.at(-1).notice, undefined);
});

test("the leader summarizes even right after its own reply", async () => {
  let routes = 0;
  const { send, persisted } = discussion({
    completeTurn: async (_provider, _context, _thinking, opts) => {
      if (opts.maxOutputTokens) {
        const decision = [{ nextSpeakers: ["member-1"] }, { nextSpeakers: ["member-0"] },
          { nextSpeakers: [], done: true, summarize: true }][routes++];
        return { text: JSON.stringify(decision) };
      }
      return { text: `point-${persisted.length}` };
    },
  });
  assert.deepEqual(await send("讨论一下项目风险"), ["member-1", "member-0", "member-0"]);
  assert.equal(persisted.at(-1).routeMeta.kind, "summary");
});

test("a settings change withdraws a stale Continue at once; an unrelated one keeps it", async () => {
  const h = discussion({ mode: "handoff", preferences: { maxTurns: 1 } });
  await h.send("ship the release plan");
  assert.equal(h.states.at(-1).resumable, true);
  const config = h.session.groupConfig;
  h.orchestrator.configChanged(groupId, { ...config, topic: "Release" });
  assert.equal(h.orchestrator.runStates().length, 1);
  // A new member order changes every later handoff stage.
  h.orchestrator.configChanged(groupId, { ...config, memberIds: [...config.memberIds].reverse() });
  assert.deepEqual(h.orchestrator.runStates(), []);
  assert.equal(h.states.at(-1).resumable, false);
  assert.equal(h.states.at(-1).running, false);

  // A change while the request is still replying means it offers no Continue once cut short.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const g = discussion({ mode: "handoff", preferences: { maxTurns: 1 }, completeTurn: async () => {
    await gate;
    return { text: "first stage" };
  } });
  const job = g.send("ship the release plan");
  for (let i = 0; i < 400 && !g.states.some((s) => s.activeSpeakerIds.length); i++) await new Promise((r) => setTimeout(r, 5));
  g.orchestrator.configChanged(groupId, { ...g.session.groupConfig, mode: "parallel" });
  release();
  await job;
  assert.equal(g.states.at(-1).notice, "turnLimit");
  assert.ok(!g.states.at(-1).resumable);
  assert.deepEqual(g.orchestrator.runStates(), []);
});

test("Flash steers unresolved decisions with a ten-second timeout, no tools and unchanged worker models", async t => {
  const timeout = t.mock.method(AbortSignal, "timeout");
  const flash = { providerId: "starai-managed-fixture", modelId: "deepseek-v4.1-flash" };
  for (const mode of ["discuss", "handoff"]) {
    const calls = [];
    const h = discussion({ mode, resolveDecisionPin: async () => flash, completeTurn: async (p, ctx, effort, opts) => {
      calls.push({ model: p.modelId, effort, ctx, max: opts.maxOutputTokens });
      if (opts.maxOutputTokens && calls.filter(c => c.max).length > 1) return { text: '{"action":"done"}' };
      return { text: opts.maxOutputTokens ? '{"nextSpeakers":["member-2"],"done":true}' : "stage done" };
    } });
    assert.deepEqual(await h.send("整理本次交付"), mode === "handoff" ? ["member-0", "member-2"] : ["member-2"]);
    const decisions = calls.filter(c => c.max);
    assert.equal(decisions.length, mode === "handoff" ? 2 : 1);
    if (mode === "handoff") assert.match(decisions[1].ctx.messages[0].content, /stage done/);
    assert.equal(h.states.at(-1).notice, undefined);
    assert.equal(decisions[0].model, flash.modelId);
    assert.equal(decisions[0].effort, "off");
    assert.equal(decisions[0].max, 220);
    assert.ok(!decisions[0].ctx.tools?.length);
    assert.ok(calls.filter(c => !c.max).every(c => c.model === "claude-sonnet-4-6"));
    assert.ok(!h.states.at(-1).skippedSpeakerIds?.length);
    await h.send("@林澈 说一下");
    assert.equal(calls.filter(c => c.max).length, decisions.length);
  }
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments[0]), [10_000, 10_000, 10_000]);
});

test("Flash is bypassed for a confirmed transfer, and invalid or unavailable decisions use roster order", async () => {
  const flash = { providerId: "starai-managed-fixture", modelId: "deepseek-v4.1-flash" };
  let lookups = 0;
  const h = discussion({ mode: "handoff", resolveDecisionPin: async () => { lookups++; return flash; },
    completeTurn: async (_p, ctx) => ({ text: ctx.systemPrompt.includes("姓名：林澈") ? designTransfer : "完成" }) });
  await h.send("@林澈 设计");
  assert.deepEqual(await h.send("开始吧"), ["member-0"]);
  assert.equal(lookups, 0);
  for (const decision of [undefined, "not JSON", '{"nextSpeakers":["member-0"],"done":true}', "error"]) {
    const run = discussion({ mode: "handoff", resolveDecisionPin: async () => decision && flash,
      completeTurn: async (_p, _ctx, _effort, opts) => {
        if (opts.maxOutputTokens && decision === "error") throw new Error("offline");
        return { text: opts.maxOutputTokens ? decision : "done" };
      } });
    assert.deepEqual(await run.send("设计全流程"), ["member-0", "member-1", "member-2"]);
  }
});

test("a real baton survives the turn limit; a quoted baton is inert and a missing recipient stops", async () => {
  for (const [tail, expected] of [["@陆鸣 接棒", ["member-2"]], ["@离职成员 接棒", []],
    ["```text\n@陆鸣 接棒", ["member-1", "member-2"]], ["    @陆鸣 接棒", ["member-1", "member-2"]]]) {
    const h = discussion({ mode: "handoff", preferences: { maxTurns: 1 },
      completeTurn: async () => ({ text: h.persisted.length === 1 ? tail : "done" }) });
    await h.send("准备方案");
    if (!expected.length) assert.equal(h.states.at(-1).notice, "noTargets");
    for (let i = 0; i < 3 && h.states.at(-1).resumable; i++) {
      await h.orchestrator.continue({ sessionId: groupId });
      await settled(h.orchestrator);
    }
    assert.deepEqual(h.persisted.slice(2).map(m => m.senderEmployeeId), expected, tail);
    assert.ok(!h.states.at(-1).resumable);
  }
});

test("a custom provider keeps its route; Flash cannot turn a malformed result into early completion", async () => {
  const flash = { providerId: "starai-managed-fixture", modelId: "deepseek-v4.1-flash" };
  let lookups = 0;
  const h = discussion({ mode: "handoff", resolveDecisionPin: async () => { lookups++; return flash; },
    completeTurn: async (_p, _ctx, _e, opts) => ({ text: opts.maxOutputTokens ? '{"nextSpeakers":42,"done":true}' : "done" }) });
  h.session.providerId = "custom";
  assert.deepEqual(await h.send("规划流程"), ["member-0", "member-1", "member-2"]);
  assert.equal(lookups, 0);
  h.session.providerId = "starai-managed-original";
  assert.deepEqual(await h.send("规划流程"), ["member-0", "member-1", "member-2"]);
  assert.equal(lookups, 4); // Brief, stage, final review and one bounded correction.
  assert.equal(h.states.at(-1).notice, "reviewPending");
  assert.equal(h.states.at(-1).resumable, true);
});

test("a failed final audit stays pending when the decision route disappears on Continue", async () => {
  const pin = { providerId: "starai-managed-fixture", modelId: "deepseek-v4.1-flash" };
  for (const onlyAtEnd of [false, true]) {
    let route = "invalid", workers = 0;
    const h = discussion({ mode: "handoff",
      resolveDecisionPin: async () => route === "missing" || (onlyAtEnd && workers < 3) ? undefined : pin,
      completeTurn: async (_p, _ctx, _e, opts) => {
        if (opts.maxOutputTokens) return { text: route === "valid" ? '{"action":"done"}' : "not a decision" };
        workers++;
        return { text: "Evidence" };
      } });
    await h.send("Review the plan together");
    assert.equal(h.states.at(-1).notice, "reviewPending");
    route = "missing";
    await h.orchestrator.continue({ sessionId: groupId });
    await settled(h.orchestrator);
    assert.equal(h.states.at(-1).notice, "reviewPending");
    assert.equal(h.states.at(-1).resumable, true);
    route = "valid";
    await h.orchestrator.continue({ sessionId: groupId });
    await settled(h.orchestrator);
    assert.equal(workers, 3);
    assert.deepEqual(h.orchestrator.runStates(), []);
  }
});

test("a billed routing failure can stop further handoff work; a stopped decision cannot start a peer", async () => {
  const resolveDecisionPin = async () => ({ providerId: "starai-managed-fixture", modelId: "deepseek-v4.1-flash" });
  const h = discussion({ mode: "handoff", resolveDecisionPin, preferences: { maxRunTokens: 50_000 },
    completeTurn: async (_p, _c, _e, opts) => {
      if (!opts.maxOutputTokens) return { text: "brief" };
      opts.onUsage({ inputTokens: 50_000, outputTokens: 0, totalTokens: 50_000 });
      throw new Error("offline");
    } });
  assert.deepEqual(await h.send("准备计划"), ["member-0"]);
  assert.equal(h.states.at(-1).notice, "tokenLimit");
  assert.equal(h.states.at(-1).tokensUsed, 50_000);
  const run = discussion({ mode: "handoff", resolveDecisionPin, completeTurn: async (_p, _c, _e, opts) => {
    if (!opts.maxOutputTokens) return { text: "brief" };
    run.orchestrator.stop(groupId);
    assert.ok(opts.signal.aborted);
    return { text: '{"nextSpeakers":["member-2"],"done":true}' };
  } });
  assert.deepEqual(await run.send("准备计划"), ["member-0"]);
  assert.equal(run.states.at(-1).notice, "stopped");
});

test("a failed stage is not offered again and a finished worker can end the pipeline early", async () => {
  const resolveDecisionPin = async () => ({ providerId: "starai-managed-fixture", modelId: "deepseek-v4.1-flash" });
  const h = discussion({ mode: "handoff", resolveDecisionPin, completeTurn: async (_p, ctx, _e, opts) => {
    if (opts.maxOutputTokens) return { text: '{"nextSpeakers":["member-0"],"done":true}' };
    if (ctx.systemPrompt.includes("姓名：陈默")) throw new Error("failed");
    return { text: "completed" };
  } });
  assert.deepEqual(await h.send("评估项目"), ["member-0", "member-1", "member-2"]);
  const done = discussion({ mode: "handoff", resolveDecisionPin, completeTurn: async (_p, _ctx, _e, opts) => ({
    text: opts.maxOutputTokens ? '{"nextSpeakers":[],"done":true}' : "completed",
  }) });
  assert.deepEqual(await done.send("评估项目"), ["member-0", "member-1"]);
  assert.equal(done.states.at(-1).notice, undefined);
  assert.ok(!done.states.at(-1).skippedSpeakerIds?.length);
});

function supervisorState(review) {
  const content = review.ctx.messages[0].content;
  return JSON.parse(content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1));
}

test("plain continuation after a modern handoff carries the goal and separates current work from past approvals", async () => {
  for (const continuousHandoff of [true, false]) {
    const observations = [];
    const reports = ["Plan: deliver a preview. Publishing needs permission.", "Measurement ready.",
      "Internal timing decision. Publishing needs permission.", "待确认：要洛音定帧号。已交接陈默重渲。", "Timing decision delivered."];
    const h = supervisedHandoff({ preferences: { continuousHandoff }, respond: async () => ({ text: reports.shift() }),
      recordDecision: (_id, event) => observations.push(event),
      decide: n => [{ action: "continue", next: "member-3" }, { action: "continue", next: "member-0" },
        { action: "continue", next: "member-2" }, { action: "wait", owner: "member-2" },
        { action: "continue", next: "member-0" }, { action: "done" }][n - 1] });
    const goal = "Produce a preview, not a public release.";
    h.persisted.push({ id: "goal", role: "user", status: "complete", content: goal },
      { id: "previous", role: "assistant", status: "complete", senderEmployeeId: "member-2", content: "Prior timing checks.",
        routeMeta: { kind: "handoff", maxRounds: 8, round: 8, brief: false, returnReview: true } });
    const workers = await h.send("继续");
    assert.equal(supervisorState(h.reviews[0]).continuation?.goal, goal);
    assert.equal(supervisorState(h.reviews[0]).allowedDecisions.some(d => d.action === "done"), false);
    assert.equal(supervisorState(h.reviews[0]).continuation.prior[0].round, 8);
    assert.equal(supervisorState(h.reviews[0]).replies.length, 1);
    const stage = supervisorState(h.reviews[3]);
    assert.equal(stage.continuation.goal, goal);
    assert.equal(stage.round, 4);
    assert.deepEqual(stage.replies.map(m => m.round), [1, 2, 3, 4]);
    assert.deepEqual(stage.readOnlyReviewers, continuousHandoff ? ["member-0", "member-3"] : ["member-3"]);
    assert.equal(stage.allowedDecisions.some(d => d.action === "wait"), false);
    assert.deepEqual(observations.slice(3).map(d => [d.hasPriorGoal, d.candidateCount, d.reviewerCount, d.waitEligible]),
      Array(continuousHandoff ? 3 : 2).fill(continuousHandoff ? [true, 3, 2, false] : [true, 2, 1, false]));
    assert.doesNotMatch(JSON.stringify(observations), /preview|member-|Publishing|待确认/u);
    assert.doesNotMatch(h.reviews[3].ctx.systemPrompt, /"action":"wait"|choose done, wait|or wait for a genuine user/i);
    assert.ok(!h.states.some(s => s.notice === "awaitingUser"));
    assert.deepEqual(workers, ["member-0", "member-3", "member-0", "member-2", ...(continuousHandoff ? ["member-0"] : [])]);
    assert.equal(h.states.at(-1).notice, continuousHandoff ? undefined : "reviewPending");
    if (continuousHandoff) assert.equal(h.persisted.at(-1).routeMeta.returnReview, true);
  }
});

test("plain continuation gives no editing authority and does not reopen a targeted or failed pass", async () => {
  for (const variant of ["normal", "targeted", "failed"]) {
    const reports = ["Opening brief.", "Verified notes.txt", "New correction needed."];
    const h = supervisedHandoff({ preferences: { continuousHandoff: true }, respond: async () => ({ text: reports.shift() }),
      decide: n => n < 3 ? { action: "continue", next: n === 1 ? "member-2" : "member-1" }
        : { action: "continue", next: "member-2", revision: { path: "notes.txt", change: "Correct a spelling issue" } } });
    h.persisted.push({ id: "goal", role: "user", status: "complete", content: `${variant === "targeted" ? "@洛音 " : ""}Edit notes.txt.` },
      { id: "prev", role: "assistant", status: variant === "failed" ? "error" : "complete", senderEmployeeId: "member-3",
        routeMeta: { kind: "handoff", round: 3, maxRounds: 8 }, content: "Prior evidence only." });
    assert.deepEqual(await h.send("continue"), ["member-0", "member-2", "member-1"]);
    assert.equal(supervisorState(h.reviews[0]).continuation?.goal, variant === "normal" ? "Edit notes.txt." : undefined);
    assert.ok(!h.persisted.some(m => m.routeMeta?.returnRevision));
    assert.equal(h.states.at(-1).notice, "reviewPending");
  }
});

test("a supervisor without a current user dependency is not prompted to wait, even with no eligible reviewers", async () => {
  const h = supervisedHandoff({ names: ["洛音", "江律"], respond: async () => ({ text: "Internal decision still pending." }),
    decide: n => n < 4 ? { action: "continue", next: `member-${n % 2}` } : { action: "blocked" } });
  await h.send("Review the timing");
  const review = h.reviews.at(-1);
  assert.deepEqual(supervisorState(review).candidates, []);
  assert.doesNotMatch(review.ctx.systemPrompt, /"action":"wait"|choose done, wait/i);
  assert.equal(h.states.at(-1).notice, "runFailed");
});

const relayOrder = ["member-0", "member-2", "member-3", "member-1"];
const lastDelivery = "Timing verified. Contrast conflict needs an internal director decision.\n@洛音 接棒";
function fullRelay({ finish, delivery = lastDelivery, ...options }) {
  const decisions = [], workers = [];
  const h = supervisedHandoff({ recordDecision: (_id, event) => decisions.push(event),
    respond: async ctx => {
      workers.push(ctx);
      return { text: ["Initial brief\n@唐粒 接棒", "Art reviewed\n@陈默 接棒", "Engineering checked", delivery][workers.length - 1]
        ?? "Decision on the newly measured contrast recorded." };
    },
    decide: (n, ctx, opts) => n === 1 ? { action: "plan", tasks: [] } : n < 4
      ? { action: "continue", next: relayOrder[n] } : finish(n, ctx, opts), ...options });
  missingArt(h);
  return { ...h, workers, decisions };
}

test("full relay reviews the fourth delivery, returns to the director and audits the result", async () => {
  const h = fullRelay({ finish: n => n === 4 ? { action: "continue", next: "member-0" } : { action: "done" } });
  assert.deepEqual(await h.send("继续"), [...relayOrder, "member-0"]);
  assert.deepEqual(h.decisions.map(d => [d.round, d.result]), [[1, "fallback"], [2, "continue"], [3, "continue"], [4, "continue"], [5, "done"]]);
  assert.deepEqual(h.decisions.filter(d => d.returnAssignment).map(d => d.round), [4]);
  const input = h.reviews[3].ctx.messages[0].content;
  assert.match(input, /"suggested":"member-0"/);
  assert.match(input, /Produce the final video/);
  assert.match(input, /Contrast conflict/);
  assert.doesNotMatch(h.workers[3].systemPrompt, /Do not hand back/);
  assert.match(h.workers[4].systemPrompt, /Read-only stage/);
  assert.equal(h.persisted.at(-1).routeMeta.round, 5);
  assert.equal(h.states.at(-1).notice, undefined);
  assert.equal(h.states.at(-1).turnsStarted, 5);
});

test("full relay can redirect without a baton, wait, close or stop even after every member spoke", async () => {
  for (const action of ["recover", "wait", "done", "stop", "change"]) {
    const h = fullRelay({ delivery: action === "recover" ? "Missing internal signoff."
      : action === "wait" ? "Awaiting your approval of the final cost." : lastDelivery,
      finish: n => {
        if (n > 4) return { action: "done" };
        if (action === "stop") h.orchestrator.stop(groupId);
        if (action === "change") h.orchestrator.configChanged(groupId, { ...h.session.groupConfig, mutedIds: ["member-2"] });
        return ["wait", "done"].includes(action) ? { action } : { action: "recover", next: "member-2" };
      } });
    assert.deepEqual(await h.send("继续"), action === "recover" ? [...relayOrder, "member-2"] : relayOrder, action);
    assert.ok(h.reviews.length >= 4);
    assert.equal(h.states.at(-1).notice, { wait: "awaitingUser", stop: "stopped" }[action]);
    if (action === "wait") assert.deepEqual(h.states.at(-1).awaitingSpeakerIds, ["member-1"]);
  }
});

test("full relay keeps the same delivery pending after failed decisions or a turn cut", async () => {
  for (const variant of ["budget", "bad", "stale", "provider"]) {
    let ready = false;
    const h = fullRelay({ preferences: { maxTurns: variant === "budget" ? 4 : 12 }, finish: () => {
      if (!ready && variant === "provider") throw new Error("offline");
      if (!ready) return { action: "continue", next: "member-1" };
      return h.workers.length === 4 ? { action: "continue", next: "member-0" } : { action: "done" };
    } });
    assert.deepEqual(await h.send("继续"), relayOrder);
    assert.equal(h.states.at(-1).notice, variant === "budget" ? "turnLimit" : "reviewPending");
    assert.equal(h.states.at(-1).resumable, true);
    assert.equal(h.reviews.length, variant === "budget" ? 3 : variant === "provider" ? 4 : 5);
    if (variant === "stale") {
      h.persisted.push({ id: "other", role: "assistant", status: "complete", content: "Unrelated." });
      await assert.rejects(h.orchestrator.continue({ sessionId: groupId }), { errorCode: "INVALID_ARGUMENT" });
      continue;
    }
    ready = true;
    await h.orchestrator.continue({ sessionId: groupId });
    await settled(h.orchestrator);
    assert.deepEqual(h.persisted.slice(-5).map(m => m.senderEmployeeId), [...relayOrder, "member-0"]);
    assert.equal(h.workers.length, 5);
    assert.match(h.reviews.at(-2).ctx.messages[0].content, /"suggested":"member-0"/);
    assert.deepEqual(h.orchestrator.runStates(), []);
  }
});

test("full relay explicit review repairs a legacy completed roster without starting the opening brief", async () => {
  const h = supervisedHandoff({ respond: async () => ({ text: "Contrast decided." }),
    decide: n => n === 1 ? { action: "continue", next: "member-0" } : { action: "done" } });
  missingArt(h);
  h.persisted.push({ id: "start", role: "user", status: "complete", content: "继续" }, ...relayOrder.map((id, i) => ({
    id: `result-${i}`, senderEmployeeId: id, role: "assistant", status: "complete", content: i === 3 ? lastDelivery : `Result ${i}`,
    routeMeta: { kind: "handoff", round: i + 1, maxRounds: 4, brief: !i, directed: i > 0 },
  })));
  assert.deepEqual(await h.send("继续接力"), ["member-0"]);
  assert.equal(h.reviews.length, 2);
  assert.match(h.reviews[0].ctx.messages[0].content, /Produce the final video/);
  assert.match(h.reviews[0].ctx.messages[0].content, /"round":4/);
  assert.equal(h.persisted.at(-1).routeMeta.round, 5);
  assert.equal(h.persisted.at(-1).routeMeta.returnReview, true);
});

test("full relay bounds review cycles even at the last possible decision and across Continue", async () => {
  let close = false;
  const replies = ["Brief", "New evidence.\n@洛音 接棒", "Decision.\n@江律 接棒", "Verified.\n@洛音 接棒"];
  const h = supervisedHandoff({ names: ["洛音", "江律"], respond: async () => ({ text: replies.shift() }),
    decide: n => close ? { action: "done" } : { action: "continue", next: `member-${n % 2}` } });
  assert.deepEqual(await h.send("Review the results"), ["member-0", "member-1", "member-0", "member-1"]);
  assert.deepEqual(h.persisted.slice(1).map(m => !!m.routeMeta.returnReview), [false, false, true, true]);
  assert.equal(h.states.at(-1).notice, "reviewPending");
  assert.equal(h.states.at(-1).resumable, true);
  assert.match(h.reviews.at(-1).ctx.messages[0].content, /"candidates":\[\]/);
  close = true;
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.equal(h.persisted.length, 5);
  assert.equal(h.states.at(-1).turnsStarted, 0);
  assert.deepEqual(h.orchestrator.runStates(), []);
});

test("full relay respects a token cutoff and a real user question before reviewing a return", async () => {
  for (const question of [false, true]) {
    const h = fullRelay({ preferences: { maxRunTokens: 50_000 },
      delivery: question ? "@用户 是否允许付费？" : lastDelivery,
      finish: (n, _ctx, opts) => {
        if (n === 4) opts.onUsage({ inputTokens: 50_000, outputTokens: 0, totalTokens: 50_000 });
        return n === 4 ? { action: "continue", next: "member-0" } : { action: "done" };
      } });
    assert.deepEqual(await h.send("继续"), relayOrder);
    assert.equal(h.states.at(-1).notice, question ? "awaitingUser" : "tokenLimit");
    if (question) {
      assert.equal(h.reviews.length, 3);
      const [pending] = h.orchestrator.runStates();
      assert.equal(pending?.pendingAsk?.question, "是否允许付费？");
      assert.ok(!pending.resumable);
      await assert.rejects(h.orchestrator.continue({ sessionId: groupId }), /nothing to continue/i);
    } else {
      await h.orchestrator.continue({ sessionId: groupId });
      await settled(h.orchestrator);
      assert.equal(h.persisted.at(-1).routeMeta.returnReview, true);
      assert.equal(h.workers.length, 5);
      assert.equal(h.states.at(-1).notice, undefined);
    }
  }
});

test("full relay legacy review rejects a targeted, stale, interrupted, ambiguous or already closed pass", async () => {
  for (const variant of ["directed", "gap", "failed", "muted", "duplicate", "closed", "quoted", "blocked"]) {
    const h = supervisedHandoff({ mutedIds: variant === "muted" ? ["member-0"] : [],
      respond: async () => ({ text: "Unexpected" }), decide: () => ({ action: "continue", next: "member-0" }) });
    h.persisted.push({ id: "old", role: "user", content: variant === "directed" ? "@洛音 只要你回答" : "Review the video" },
      ...relayOrder.map((id, i) => ({ role: "assistant", id: `msg-${i}`, status: i === 1 && variant === "failed" ? "error" : "complete",
        senderEmployeeId: i === 1 && variant === "duplicate" ? "member-0" : id,
        content: i === 3 ? ({ closed: "Delivered", quoted: "> @洛音 接棒", blocked: "@用户 确认付款？" }[variant] ?? lastDelivery) : "Evidence",
        routeMeta: { kind: "handoff", round: i === 1 && variant === "gap" ? 3 : i + 1, brief: !i, maxRounds: 4 } })));
    assert.deepEqual(await h.send("继续接力"), [], variant);
    assert.equal(h.reviews.length, 0, variant);
    assert.equal(h.states.at(-1).notice, variant === "blocked" ? "awaitingUser" : "noTargets", variant);
  }
});

test("default handoff passes the former 8 rounds and 12 starts, and an explicit cap still stops it", async () => {
  for (const standard of [false, true]) {
    let count = 0;
    const h = supervisedHandoff({ respond: async () => ({ text: `Evidence ${++count}` }),
      decide: () => count >= 14 ? { action: "done" } : { action: "continue", next: `member-${count % 4}` } });
    h.session.groupConfig.maxTurns = 12;
    if (!standard) delete h.session.groupConfig.continuousHandoff;
    const speakers = await h.send("核对并修订交付文件");
    assert.equal(speakers.length, standard ? 8 : 14);
    assert.equal(h.states.at(-1).maxTurns, standard ? 12 : undefined);
    assert.equal(h.states.at(-1).notice, standard ? "reviewPending" : undefined);
    assert.equal(h.persisted.at(-1).routeMeta.round, speakers.length);
    assert.equal(h.persisted.at(-1).routeMeta.maxRounds, standard ? 8 : undefined);
  }
});

test("a handoff preference cannot remove the turn budget of another mode", async () => {
  for (const mode of ["discuss", "parallel", "debate"]) {
    const h = discussion({ mode, preferences: { continuousHandoff: true, maxTurns: 1 } });
    assert.equal((await h.send("@所有人 一起评审交付")).length, 1);
    assert.equal(h.states.at(-1).maxTurns, 1);
    assert.ok(!h.states.at(-1).continuousHandoff);
  }
});

const continuous = { continuousHandoff: true, maxTurns: 2 };
test("continuous handoff upgrades a paused 8/8 review and passes 12 starts without replay", async () => {
  const owners = [0, 1, 3, 1, 0, 2, 3, 2];
  let count = 0;
  const h = supervisedHandoff({ respond: async () => ({ text: `Result ${++count}${count === 8 ? "\n@陈默 接棒" : ""}` }),
    decide: () => count >= 22 ? { action: "done" } : { action: "continue", next: `member-${owners[count] ?? (count % 2 ? 2 : 3)}` } });
  assert.equal((await h.send("核对并修订交付文件")).length, 8);
  assert.equal(h.states.at(-1).notice, "reviewPending");
  Object.assign(h.session.groupConfig, { continuousHandoff: true });
  h.orchestrator.configChanged(groupId, h.session.groupConfig);
  const before = h.persisted.map(m => m.id);
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.equal(count, 22);
  assert.deepEqual(h.persisted.slice(0, before.length).map(m => m.id), before);
  assert.equal(h.persisted[9].senderEmployeeId, "member-3");
  assert.equal(h.persisted[9].routeMeta.returnReview, true);
  assert.equal(h.persisted.at(-1).routeMeta.round, 22);
  assert.equal(h.persisted.at(-1).routeMeta.continuousHandoff, true);
  assert.equal(h.states.at(-1).turnsStarted, 14);
  assert.equal(h.states.at(-1).notice, undefined);
  assert.deepEqual(h.orchestrator.runStates(), []);
  assert.match(h.reviews.at(-1).ctx.messages[0].content, /核对并修订交付文件/);
});

test("continuous handoff pauses a repeated cycle, reviews on Continue and respects a real question", async () => {
  let close = false, workers = 0;
  const h = supervisedHandoff({ preferences: continuous,
    respond: async () => ({ text: ++workers % 2 ? "Same review" : "Same report" }),
    decide: () => close || workers >= 10 ? { action: "done" } : { action: "continue", next: `member-${workers % 2}` } });
  await h.send("确认文件是否可交付");
  assert.equal(h.states.at(-1).notice, "handoffStalled");
  assert.equal(h.states.at(-1).resumable, true);
  assert.ok(workers < 10);
  const before = workers;
  close = true;
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.equal(workers, before);
  assert.deepEqual(h.orchestrator.runStates(), []);
  const q = supervisedHandoff({ preferences: continuous, respond: async () => ({ text: "@用户 确认付款吗？" }),
    decide: () => ({ action: "continue", next: "member-1" }) });
  assert.deepEqual(await q.send("梳理执行进度"), ["member-0"]);
  assert.equal(q.states.at(-1).notice, "awaitingUser");
  assert.equal(q.reviews.length, 0);
});

test("continuous handoff requires a supervisor, respects token limits, Stop and explicit targeting", async () => {
  for (const reason of ["offline", "tokenLimit", "stopped"]) {
    let workers = 0;
    const h = supervisedHandoff({ preferences: { ...continuous, maxRunTokens: 50_000 },
      respond: async () => ({ text: `Result ${++workers}\n@江律 接棒` }),
      decide: (n, _ctx, opts) => {
        if (reason === "offline") throw Error("offline");
        if (reason === "tokenLimit") opts.onUsage({ inputTokens: 50_000, outputTokens: 0, totalTokens: 50_000 });
        if (reason === "stopped") h.orchestrator.stop(groupId);
        return { action: "continue", next: "member-1" };
      } });
    assert.deepEqual(await h.send("核对工作进度"), ["member-0"]);
    assert.equal(h.states.at(-1).notice, reason === "offline" ? "reviewPending" : reason);
    assert.equal(h.states.at(-1).resumable, true);
    const audits = h.reviews.length;
    assert.deepEqual(await h.send("@洛音 只要你检查进度"), ["member-0"]);
    assert.equal(h.reviews.length, audits);
  }
});

test("continuous handoff resumes the coordinator's final review without rebuilding the board", async () => {
  const tasks = [{ id: "mix", title: "Verify cues", assignee: "member-1" }];
  let count = 0, ready = false;
  const h = supervisedHandoff({ preferences: continuous,
    respond: async ctx => {
      assert.doesNotMatch(ctx.systemPrompt, /Infinity/);
      return { text: `Stage ${++count}` };
    },
    decide: () => {
      if (count === 1) return { action: "plan", tasks };
      if (count === 2) return { action: "continue" };
      if (!ready) throw Error("offline");
      return count === 3 ? { action: "continue", next: "member-1" } : { action: "done" };
    } });
  assert.deepEqual(await h.send("按计划检查并交付"), ["member-0", "member-1", "member-0"]);
  assert.equal(h.persisted.at(-1).routeMeta.kind, "summary");
  assert.equal(h.states.at(-1).notice, "reviewPending");
  ready = true;
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.equal(count, 4);
  assert.equal(h.persisted.at(-1).routeMeta.returnReview, true);
  assert.equal(h.states.at(-1).tasks[0].status, "done");
  assert.ok(h.states.every(s => s.continuousHandoff && s.maxRounds === 0));
  assert.equal(h.states.at(-1).notice, undefined);
});

test("continuous handoff denies an unbound revision and refuses a stale paused delivery", async () => {
  const h = supervisedHandoff({ preferences: continuous, respond: async () => ({ text: "Can inspect the brief." }),
    decide: n => n === 1 ? { action: "continue", next: "member-1" } :
      { action: "continue", next: "member-0", revision: { path: "../outside.txt", change: "Replace existing data" } } });
  assert.deepEqual(await h.send("只读核对文档"), ["member-0", "member-1"]);
  assert.equal(h.states.at(-1).notice, "reviewPending");
  assert.equal(h.reviews.length, 3);
  h.persisted.push({ ...h.persisted.at(-1), id: "intervening-reply" });
  await assert.rejects(h.orchestrator.continue({ sessionId: groupId }), /conversation changed/);
  assert.equal(h.reviews.length, 3);
  assert.deepEqual(h.orchestrator.runStates(), []);
});

test("continuous handoff never falls through to the roster after a failed brief or an unbound cue", async () => {
  const failed = supervisedHandoff({ preferences: continuous, respond: async () => { throw Error("fixture failure"); },
    decide: () => ({ action: "continue", next: "member-1" }) });
  assert.deepEqual(await failed.send("核对交付进度"), ["member-0"]);
  assert.equal(failed.states.at(-1).notice, "runFailed");
  const cue = supervisedHandoff({ preferences: continuous, respond: async () => ({ text: "Ready." }),
    decide: () => ({ action: "done" }) });
  assert.deepEqual(await cue.send("@唐粒"), ["member-2"]);
  assert.equal(cue.reviews.length, 0);
});

test("a supervised team resumes a read-only lead review and delivers the final export exactly once", async t => {
  const projectPath = mkdtempSync(join(process.env.PI_SCRATCH_DIR || tmpdir(), "review-export-"));
  t.after(() => rmSync(projectPath, { recursive: true, force: true }));
  const tasks = [
    { id: "draft", assignee: "member-2", title: "Produce preview", outputs: ["sample.mp4"] },
    { id: "gate", assignee: "member-0", kind: "review", title: "Inspect sample", dependsOn: ["draft"], outputs: [] },
    { id: "export", assignee: "member-2", title: "Correct contrast and export final video", dependsOn: ["gate"], outputs: ["final.mp4"] },
  ];
  let paused = false;
  const turns = [];
  const h = supervisedHandoff({ preferences: continuous, projectPath,
    respond: async ctx => {
      const id = /You own task (\w+)/u.exec(ctx.systemPrompt)?.[1] ?? (turns.length ? "summary" : "brief");
      turns.push(id);
      if (id === "draft" || id === "export") writeFileSync(join(projectPath, id === "draft" ? "sample.mp4" : "final.mp4"), "fixture");
      if (id === "gate") {
        assert.match(ctx.systemPrompt, /Read-only stage/);
        return { text: "Increase contrast.\nREVIEW: changes_requested" };
      }
      if (id === "export") assert.match(ctx.systemPrompt, /Address the review findings/);
      return { text: `Completed ${id}` };
    },
    decide: (_n, ctx) => {
      const s = supervisorState({ ctx });
      if (s.phase === "brief") return { action: "plan", tasks };
      if (!paused && s.progress?.[1].reviewOutcome === "changes_requested") { paused = true; throw Error("offline"); }
      if (s.phase === "board") {
        assert.equal(s.allowedDecisions.some(d => d.action === "done"), false);
        return { action: "continue" };
      }
      return { action: "done" };
    } });
  await h.send("制作并交付最终 MP4 文件");
  assert.deepEqual(turns, ["brief", "draft", "gate"]);
  assert.equal(h.states.at(-1).reviewIssue, "unavailable");
  assert.equal(h.persisted.at(-1).routeMeta.returnReview, true);
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.deepEqual(turns, ["brief", "draft", "gate", "export", "summary"]);
  assert.equal(h.states.at(-1).notice, undefined);
  assert.deepEqual(h.states.at(-1).tasks.map(x => x.status), ["done", "done", "done"]);
});

test("an approved final lead review replaces the summary, retains its decision and hides its protocol footer", async () => {
  const tasks = [
    { id: "proposal", title: "Compare options", assignee: "member-2" },
    { id: "accept", title: "Review the comparison", assignee: "member-0", kind: "review", dependsOn: ["proposal"] },
  ];
  const h = supervisedHandoff({ preferences: continuous,
    respond: async ctx => ({ text: /You own task accept/u.test(ctx.systemPrompt) ? "Comparison accepted.\nREVIEW: approved" : "Comparison" }),
    decide: n => n === 1 ? { action: "plan", tasks } : { action: n === 2 ? "continue" : "done" } });
  assert.deepEqual(await h.send("Compare the options and review the result"), ["member-0", "member-2", "member-0"]);
  assert.equal(h.persisted.at(-1).content, "Comparison accepted.");
  assert.equal(h.states.at(-1).tasks[1].reviewOutcome, "approved");
  assert.equal(h.states.at(-1).notice, undefined);
  assert.equal(h.reviews.length, 3);
});

test("a terminal review cannot substitute for a missing final movie or repeat the reviewer on Continue", async t => {
  const projectPath = mkdtempSync(join(process.env.PI_SCRATCH_DIR || tmpdir(), "final-review-"));
  t.after(() => rmSync(projectPath, { recursive: true, force: true }));
  const file = join(projectPath, "movie.mp4");
  const tasks = [
    { id: "movie", title: "Export final video", assignee: "member-2", outputs: ["movie.mp4"] },
    { id: "accept", title: "Inspect the movie", assignee: "member-0", kind: "review", dependsOn: ["movie"] },
  ];
  const h = supervisedHandoff({ preferences: continuous, projectPath,
    respond: async ctx => {
      if (/You own task movie/u.test(ctx.systemPrompt)) writeFileSync(file, "fixture");
      if (/You own task accept/u.test(ctx.systemPrompt)) {
        rmSync(file);
        return { text: "Reviewed the export.\nREVIEW: approved" };
      }
      return { text: "Movie ready for review." };
    },
    decide: n => n === 1 ? { action: "plan", tasks } : { action: n === 2 ? "continue" : "done" } });
  assert.deepEqual(await h.send("制作最终短片"), ["member-0", "member-2", "member-0"]);
  assert.equal(h.states.at(-1).notice, "reviewPending");
  assert.equal(h.states.at(-1).reviewIssue, "delivery");
  const count = h.persisted.length;
  writeFileSync(file, "restored fixture");
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.equal(h.persisted.length, count);
  assert.equal(h.states.at(-1).notice, undefined);
});

test("a bare continuation cannot close a historical movie goal on a text-only review", async () => {
  const h = fullRelay({ finish: n => n === 4 ? { action: "continue", next: "member-0" } : { action: "done" } });
  h.persisted[0].content = "Produce the final video and verify it.";
  assert.deepEqual(await h.send("继续"), [...relayOrder, "member-0"]);
  assert.equal(h.states.at(-1).notice, "reviewPending");
  assert.equal(h.states.at(-1).reviewIssue, "delivery");
  assert.equal(h.decisions.at(-1).validationCode, "premature_completion");
  assert.equal(h.states.at(-1).resumable, true);
});

test("continuous production switches from one review to a real board with the original worker", async t => {
  const projectPath = mkdtempSync(join(process.env.PI_SCRATCH_DIR || tmpdir(), "relay-production-"));
  t.after(() => rmSync(projectPath, { recursive: true, force: true }));
  const turns = [];
  const h = supervisedHandoff({ preferences: continuous, projectPath,
    respond: async ctx => {
      const task = /You own task (\w+)/u.exec(ctx.systemPrompt)?.[1];
      turns.push(task ?? "relay");
      if (task === "export") writeFileSync(join(projectPath, "result.csv"), "id\n1\n");
      return { text: ["Scope", "Analysis ready", "Analysis approved; export next", "Exported", "Delivered"][turns.length - 1] ?? "No progress" };
    },
    decide: n => [{ action: "continue", next: "member-2" }, { action: "continue", next: "member-0" },
      { action: "continue", next: "member-2" },
      { action: "plan", tasks: [{ id: "export", title: "Export CSV", assignee: "member-2", outputs: ["result.csv"] }] },
      { action: "continue" }, { action: "done" }][n - 1] ?? { action: "blocked" } });
  await h.send("分析数据并导出 CSV 文件");
  assert.deepEqual(turns, ["relay", "relay", "relay", "export", "relay"]);
  assert.equal(h.persisted[3].routeMeta.returnReview, true);
  assert.ok(!h.persisted[4].routeMeta.returnReview);
  assert.equal(h.states.at(-1).tasks[0].status, "done");
  assert.equal(h.states.at(-1).notice, undefined);
});

test("pre-existing files cannot satisfy a new production task without a change", async t => {
  const projectPath = mkdtempSync(join(process.env.PI_SCRATCH_DIR || tmpdir(), "stale-board-"));
  t.after(() => rmSync(projectPath, { recursive: true, force: true }));
  writeFileSync(join(projectPath, "old.csv"), "old data");
  const h = supervisedHandoff({ preferences: continuous, projectPath, respond: async () => ({ text: "Done" }),
    decide: n => n === 1 ? { action: "plan", tasks: [{ id: "export", assignee: "member-2", title: "Export CSV", outputs: ["old.csv"] }] }
      : n === 2 ? { action: "continue" } : { action: "done" } });
  await h.send("Export a CSV file");
  assert.notEqual(h.states.at(-1).notice, undefined);
  assert.notEqual(h.states.at(-1).tasks[0].status, "done");
});

test("Continue after a blocked export schedules only missing production without replaying analysis", async t => {
  const projectPath = mkdtempSync(join(process.env.PI_SCRATCH_DIR || tmpdir(), "relay-resume-"));
  t.after(() => rmSync(projectPath, { recursive: true, force: true }));
  const turns = [];
  const h = supervisedHandoff({ projectPath, preferences: continuous, respond: async ctx => {
    const task = /You own task (\w+)/u.exec(ctx.systemPrompt)?.[1];
    turns.push(task ?? "relay");
    if (task === "save") writeFileSync(join(projectPath, "report.csv"), "new data");
    return { text: `Stage ${turns.length}` };
  }, decide: n => [{ action: "continue", next: "member-2" }, { action: "blocked" },
    { action: "plan", tasks: [{ id: "save", assignee: "member-2", title: "Export CSV", outputs: ["report.csv"] }] },
    { action: "continue" }, { action: "done" }][n - 1] ?? { action: "blocked" } });
  await h.send("Export a CSV report");
  assert.equal(h.states.at(-1).resumable, true);
  assert.equal(h.states.at(-1).reviewIssue, "delivery");
  await h.orchestrator.continue({ sessionId: groupId });
  await settled(h.orchestrator);
  assert.deepEqual(turns, ["relay", "relay", "save", "relay"]);
  assert.equal(h.states.at(-1).notice, undefined);
  assert.equal(h.states.at(-1).tasks[0].status, "done");
});

test("a pending question survives reload and restart only until the next answer", async () => {
  let row;
  let calls = 0;
  const h = discussion({ completeTurn: async () => ({ text: ++calls === 1
    ? "@用户 你想选哪种颜色？\n- 红色\n- 蓝色" : "已选红色。" }) });
  const deps = h.orchestrator.deps;
  const original = deps.getHost();
  const host = { async call(method, params) {
    if (method === "groupRuns.upsert") { row = structuredClone(params); return { ok: true }; }
    if (method === "groupRuns.list") return { runs: row ? [row] : [] };
    if (method === "groupRuns.get") return { run: row };
    return original.call(method, params);
  } };
  deps.getHost = () => host;
  await h.orchestrator.sendAndWait({ sessionId: groupId, text: "@林澈 帮我选颜色" });
  const question = row.state.pendingAsk;
  assert.deepEqual(question?.options, ["红色", "蓝色"]);
  assert.deepEqual(h.orchestrator.runStates()[0]?.pendingAsk, question);
  // Rust's JSONL projection does not preserve Electron-only turn IDs.
  const tail = h.persisted.at(-1);
  delete tail.turnId;
  const binding = row.waiting;
  row.waiting = { ...binding, lastId: "replaced-reply" };
  assert.deepEqual(await new GroupOrchestrator(deps).hydrateFromHost(), []);
  row.waiting = null;
  assert.deepEqual((await new GroupOrchestrator(deps).hydrateFromHost())[0]?.pendingAsk, question);
  row.waiting = binding;
  const restored = new GroupOrchestrator(deps);
  assert.deepEqual((await restored.hydrateFromHost())[0]?.pendingAsk, question);
  const prior = row;
  await restored.sendAndWait({ sessionId: groupId, text: "红色" });
  assert.equal(restored.runStates().some(s => s.pendingAsk), false);
  row = prior;
  assert.deepEqual(await new GroupOrchestrator(deps).hydrateFromHost(), [], "stale ledger after the answer");
});

test("scheduled groups wait for interactive work, serialize launches and settle by run", async () => {
  const { createGroupRoutineDispatcher } = await import("../electron/main/runtime/scheduled-group.ts");
  const starts = [], finished = [];
  const gates = Array.from({ length: 3 }, () => Promise.withResolvers());
  const entered = gates.map(() => Promise.withResolvers());
  const h = discussion({ completeTurn: async (_provider, _context, _thinking, opts) => {
    const index = starts.length;
    starts.push(opts.signal);
    entered[index].resolve();
    await gates[index].promise;
    if (index === 2) throw Error("fixture model unavailable");
    return { text: "done" };
  } });
  const host = { async call(method, params) {
    assert.equal(method, "scheduled.finishRun");
    finished.push([params.runId, params.status]);
  } };
  const dispatch = createGroupRoutineDispatcher(() => h.orchestrator, assert.fail);
  const launch = (runId) => dispatch({ sessionId: groupId, runId, prompt: `@林澈 ${runId}` }, host, () => true);
  await h.orchestrator.send({ sessionId: groupId, text: "@林澈 interactive" });
  await entered[0].promise;
  const a = launch("a"), b = launch("b");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts[0].aborted, false);
  assert.equal(starts.length, 1);
  gates[0].resolve();
  await a;
  await entered[1].promise;
  assert.deepEqual(finished, []);
  assert.equal(starts[1].aborted, false);
  gates[1].resolve();
  await b;
  await entered[2].promise;
  gates[2].resolve();
  await settled(h.orchestrator);
  assert.deepEqual(finished, [["a", "completed"], ["b", "error"]]);
  assert.deepEqual(h.persisted.filter(m => m.role === "user").map(m => m.content), ["@林澈 interactive", "@林澈 a", "@林澈 b"]);
});

test("a routine cannot consume a pending answer, and an interrupted routine closes only its own row", async () => {
  const { createGroupRoutineDispatcher } = await import("../electron/main/runtime/scheduled-group.ts");
  const finished = [];
  const entered = Promise.withResolvers();
  let calls = 0;
  const h = discussion({ completeTurn: async (_provider, _context, _thinking, opts) => {
    if (++calls === 1) {
      entered.resolve();
      await new Promise(resolve => opts.signal.addEventListener("abort", resolve, { once: true }));
      opts.signal.throwIfAborted();
    }
    return { text: "@用户 允许继续吗？" };
  } });
  const host = { async call(_method, params) { finished.push([params.runId, params.status]); } };
  const dispatch = createGroupRoutineDispatcher(() => h.orchestrator, assert.fail);
  const launch = (runId) => dispatch({ sessionId: groupId, runId, prompt: "@林澈 routine" }, host, () => true);
  await launch("first");
  await entered.promise;
  await h.send("@林澈 user message");
  assert.deepEqual(finished, [["first", "aborted"]]);
  await assert.rejects(launch("second"), { errorCode: "AGENT_BUSY" });
  assert.equal(calls, 2);
  assert.equal(h.orchestrator.runStates()[0]?.pendingAsk?.question, "允许继续吗？");
});

test("a queued group routine cannot start after the runtime is replaced", async () => {
  const { createGroupRoutineDispatcher } = await import("../electron/main/runtime/scheduled-group.ts");
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const h = discussion({ completeTurn: async () => {
    entered.resolve();
    await gate.promise;
    return { text: "ready" };
  } });
  await h.orchestrator.send({ sessionId: groupId, text: "@林澈 interactive" });
  await entered.promise;
  let current = true;
  const dispatch = createGroupRoutineDispatcher(() => h.orchestrator, assert.fail);
  const pending = dispatch({ sessionId: groupId, runId: "stale", prompt: "@林澈 stale" }, { call: assert.fail }, () => current);
  await new Promise(resolve => setImmediate(resolve));
  current = false;
  gate.resolve();
  await assert.rejects(pending, /runtime stopped/);
  assert.deepEqual(h.persisted.filter(m => m.role === "user").map(m => m.content), ["@林澈 interactive"]);
});
