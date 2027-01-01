import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const id = "pi.official-enhancements";
const pluginDir = fileURLToPath(new URL(`../resources/plugins/${id}/`, import.meta.url));
const hostEntry = fileURLToPath(new URL("../electron/main/plugin-host-process.mjs", import.meta.url));

function spawnProcess({ entry }) {
  const child = fork(entry, [], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  return {
    postMessage: (message) => { if (child.connected) child.send(message); },
    onMessage: (handler) => child.on("message", handler),
    onExit: (handler) => child.on("exit", (code) => handler(code ?? 0)),
    kill: () => child.kill(),
  };
}

test("bundled Enhancements enables titles and memory by default", { timeout: 20_000 }, async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-enhancements-"));
  const previousData = process.env.PI_DESKTOP_DATA_DIR;
  process.env.PI_DESKTOP_DATA_DIR = dataDir;
  const { PluginRuntime } = await import("../electron/main/plugin-runtime.ts");
  const manifest = JSON.parse(await readFile(join(pluginDir, "manifest.json"), "utf8"));
  const { promise: titleWritten, resolve: receiveTitle } = Promise.withResolvers();
  const completions = [];
  const contextReads = [];
  const transcriptReads = [];
  const suggestions = [];
  const runtime = new PluginRuntime({
    hostEntry,
    spawnProcess,
    getActiveSession: () => ({ sessionId: "session-1", modelKey: "fixture/model" }),
    isPluginActiveInProject: (pluginId) => pluginId === id,
    suggestComposer: async (offer) => { suggestions.push(offer); return { shown: true }; },
    listModels: async () => [{ key: "fixture/model", isDefault: true }],
    complete: async (request) => {
      completions.push(request);
      return { text: completions.length === 1 ? "New generated title" : "Improved draft" };
    },
    session: {
      getAutoTitleContext: async (_id, { sessionId }) => {
        contextReads.push(sessionId);
        return sessionId === "session-1"
          ? { expectedTitle: "First draft", userPrompt: "Review this draft", assistantReply: "Reviewed the draft" }
          : null;
      },
      setAutoTitle: async (pluginId, request) => {
        receiveTitle({ pluginId, ...request });
        return { updated: true };
      },
      listMessages: async (...args) => { transcriptReads.push(args); return { items: [] }; },
    },
  });
  t.after(async () => {
    try { await runtime.unload(id); }
    finally {
      if (previousData === undefined) delete process.env.PI_DESKTOP_DATA_DIR;
      else process.env.PI_DESKTOP_DATA_DIR = previousData;
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  assert.equal(manifest.id, id);
  assert.equal(manifest.enabledByDefault, true);
  const load = () => runtime.loadFromPath(pluginDir, manifest.permissions);
  const invoke = (channel, payload) => runtime.invokePanelBridge(id, channel, payload);
  const turn = (sessionId, turnId) => runtime.broadcastEvent("session:turnEnded", [{ sessionId, turnId, reason: "completed" }]);
  const transform = () => runtime.runComposerTransform({ pluginId: id, id: "enhance", text: "Review draft" });
  await load();
  const { settings } = await invoke("enhancements.panelState");
  assert.equal(settings.titlesEnabled, true);
  assert.equal(settings.predictionsEnabled, false);
  assert.equal(settings.promptEnhancementEnabled, false);
  const memoryState = await invoke("memory.state");
  assert.equal(memoryState.ok, true, JSON.stringify(memoryState));
  assert.equal(memoryState.settings.enabled, true);
  assert.equal(memoryState.settings.userEnabled, true);
  assert.equal(memoryState.settings.aiReadEnabled, true);
  assert.equal(memoryState.settings.aiWriteEnabled, true);
  const memory = runtime.getTools().find((tool) => tool.pluginId === id && tool.name === "memory");
  assert.ok(memory);
  const disabled = await invoke("memory.settings", { partial: { enabled: false } });
  assert.equal(disabled.ok, true, JSON.stringify(disabled));
  await assert.rejects(memory.execute({ action: "recall" }, { sessionId: "session-1" }), { code: "MEMORY_DISABLED" });
  await assert.rejects(transform(), { code: "ENHANCEMENT_DISABLED" });
  assert.equal((await invoke("enhancements.testModel")).code, "ENHANCEMENT_DISABLED");
  assert.deepEqual(completions, []);

  turn("session-1", "turn-1");
  assert.deepEqual(await titleWritten, {
    pluginId: id, sessionId: "session-1", expectedTitle: "First draft", title: "New generated title",
  });
  assert.match(completions[0].messages[0].content, /Review this draft[\s\S]*Reviewed the draft/);
  assert.equal(completions[0].includeSessionContext, false);
  assert.equal(completions.length, 1);
  assert.deepEqual(transcriptReads, []);
  assert.deepEqual(suggestions, []);

  // Save explicit choices through the actual panel bridge and reload the process.
  const saved = await invoke("enhancements.saveSettings", { titlesEnabled: false, promptEnhancementEnabled: true });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  await runtime.unload(id);
  await load();
  assert.equal((await invoke("memory.state")).settings.enabled, false);
  const reloaded = (await invoke("enhancements.panelState")).settings;
  assert.equal(reloaded.titlesEnabled, false);
  assert.equal(reloaded.predictionsEnabled, false);
  assert.equal(reloaded.promptEnhancementEnabled, true);
  turn("session-1", "turn-2");
  assert.equal(await transform(), "Improved draft");
  assert.deepEqual(contextReads, ["session-1"]);
  assert.equal(completions.length, 2);
});

test("bundled Enhancements summarizes the session title immediately on userMessagePersisted and handles fallback race", { timeout: 20_000 }, async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-enhancements-immediate-"));
  const previousData = process.env.PI_DESKTOP_DATA_DIR;
  process.env.PI_DESKTOP_DATA_DIR = dataDir;
  const { PluginRuntime } = await import("../electron/main/plugin-runtime.ts");
  const manifest = JSON.parse(await readFile(join(pluginDir, "manifest.json"), "utf8"));
  const { promise: titleWritten, resolve: receiveTitle } = Promise.withResolvers();
  const completions = [];
  let currentTitle = "New task";
  let titleSource = "default";
  let contextReads = 0;

  const runtime = new PluginRuntime({
    hostEntry,
    spawnProcess,
    getActiveSession: () => ({ sessionId: "session-immediate", modelKey: "fixture/model" }),
    isPluginActiveInProject: (pluginId) => pluginId === id,
    listModels: async () => [{ key: "fixture/model", isDefault: true }],
    complete: async (request) => {
      completions.push(request);
      // Simulate `session.deriveTitle` landing while the title model is thinking.
      currentTitle = "安装技能包";
      return { text: "安装 Skill" };
    },
    session: {
      getAutoTitleContext: async () => {
        contextReads += 1;
        if (titleSource !== "default") return null;
        return {
          expectedTitle: currentTitle,
          userPrompt: "@/Users/star/.pi-desktop/scratch/abc/pasted/pasted-12345678.zip 安装技能包",
          assistantReply: null,
        };
      },
      setAutoTitle: async (pluginId, request) => {
        if (titleSource !== "default" || request.expectedTitle !== currentTitle) {
          return { updated: false };
        }
        currentTitle = request.title;
        titleSource = "generated";
        receiveTitle({ pluginId, ...request });
        return { updated: true };
      },
    },
  });
  t.after(async () => {
    try { await runtime.unload(id); }
    finally {
      if (previousData === undefined) delete process.env.PI_DESKTOP_DATA_DIR;
      else process.env.PI_DESKTOP_DATA_DIR = previousData;
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  await runtime.loadFromPath(pluginDir, manifest.permissions);
  runtime.broadcastEvent(
    "session:userMessagePersisted",
    [{ sessionId: "session-immediate", turnId: "turn-1", messageId: "msg-1" }],
    (pluginId) => pluginId === id,
  );
  assert.deepEqual(await titleWritten, {
    pluginId: id,
    sessionId: "session-immediate",
    expectedTitle: "安装技能包",
    title: "安装 Skill",
  });
  assert.equal(completions.length, 1);

  // Subsequent `session:turnEnded` sees `titleSource === "generated"` and skips re-running completion.
  runtime.broadcastEvent(
    "session:turnEnded",
    [{ sessionId: "session-immediate", turnId: "turn-1", reason: "completed" }],
    (pluginId) => pluginId === id,
  );
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(completions.length, 1);
  assert.ok(contextReads >= 3);
});

test("project memory protects revisions and global memory supports direct saves and deletes", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-memory-save-"));
  const previousData = process.env.PI_DESKTOP_DATA_DIR;
  process.env.PI_DESKTOP_DATA_DIR = dataDir;
  const { PluginRuntime } = await import("../electron/main/plugin-runtime.ts");
  const manifest = JSON.parse(await readFile(join(pluginDir, "manifest.json"), "utf8"));
  const ctx = { sessionId: "memory-session", mode: "agent" };
  const runtime = new PluginRuntime({
    hostEntry, spawnProcess,
    getWorkspacePath: () => dataDir,
    getActiveSession: () => ({ sessionId: ctx.sessionId, projectPath: dataDir }),
    isPluginActiveInProject: (pluginId) => pluginId === id,
  });
  t.after(async () => {
    try { await runtime.unload(id); }
    finally {
      if (previousData === undefined) delete process.env.PI_DESKTOP_DATA_DIR;
      else process.env.PI_DESKTOP_DATA_DIR = previousData;
      await rm(dataDir, { recursive: true, force: true });
    }
  });
  const load = () => runtime.loadFromPath(pluginDir, manifest.permissions);
  await load();
  const execute = (args) => runtime.getTools().find((tool) => tool.name === "memory").execute(args, ctx);
  const save = { action: "save", scope: "project", title: "Release branch", content: "Use main.", limit: 1, expectedRevision: 1 };
  const settings = (aiWriteEnabled) => runtime.invokePanelBridge(id, "memory.settings", { partial: { enabled: true, aiWriteEnabled } });
  const directUserSave = await execute({ action: "save", scope: "user", content: "Prefer short answers." });
  assert.equal(directUserSave.ok, true);
  assert.equal(directUserSave.proposed, undefined);
  assert.equal(directUserSave.memory.content, "Prefer short answers.");
  assert.deepEqual((await runtime.invokePanelBridge(id, "memory.state")).entries.map((e) => e.content), ["Prefer short answers."]);
  await assert.rejects(execute({ ...save, owner: "other" }), { code: "MEMORY_INVALID_INPUT" });
  await assert.rejects(execute({ ...save, expectedRevision: 2 }), { code: "MEMORY_INVALID_INPUT" });
  const first = await execute(save);
  assert.equal(first.memory.revision, 1);
  assert.equal((await settings(false)).ok, true);
  await assert.rejects(execute(save), { code: "MEMORY_DISABLED" });
  await runtime.unload(id);
  await load();
  await assert.rejects(execute(save), { code: "MEMORY_DISABLED" });
  assert.equal((await settings(true)).ok, true);
  assert.equal((await execute(save)).memory.id, first.memory.id);
  const edit = { ...save, content: "Use stable." };
  await assert.rejects(execute(edit), { code: "MEMORY_CONFLICT" });
  const edited = await execute({ ...edit, id: first.memory.id });
  assert.equal(edited.memory.revision, 2);
  await assert.rejects(execute({ ...save, id: first.memory.id }), { code: "MEMORY_CONFLICT" });
  const state = await runtime.invokePanelBridge(id, "memory.state");
  assert.deepEqual(
    state.entries.filter((entry) => entry.scope === "project").map((entry) => entry.content),
    [edit.content],
  );

  const tool = runtime.getTools().find((entry) => entry.name === "memory");
  for (const mode of ["plan", "goal"]) {
    await assert.rejects(tool.execute({ action: "daily_append", content: "must not persist" }, { ...ctx, mode }), { code: "PERMISSION_DENIED" });
    assert.equal((await tool.execute({ action: "scratchpad_list" }, { ...ctx, mode })).ok, true);
  }
  await execute({ action: "daily_append", date: "2026-09-14", content: "Synthetic release note" });
  await runtime.unload(id);
  await load();
  const panel = await runtime.invokePanelBridge(id, "memory.state");
  const note = panel.entries.find((entry) => entry.content.includes("Synthetic release note"));
  assert.ok(note);
  const removed = await runtime.invokePanelBridge(id, "memory.delete", {
    context: panel.context, scope: "project", id: note.id, expectedRevision: note.revision,
  });
  assert.equal(removed.ok, true);
  assert.deepEqual(
    removed.entries.filter((entry) => entry.scope === "project").map((entry) => entry.id),
    [first.memory.id],
  );
  const globalTool = (name) => runtime.getTools().find(tool => tool.pluginId === id && tool.name === name);
  const propose = globalTool("propose_user_memory");
  const recall = globalTool("recall_user_memory");
  assert.ok(propose && recall);
  const preference = { content: "Prefer short answers." };
  const secondPreference = { content: "Prefer concise bullet lists." };
  const query = { query: "short" };
  await assert.rejects(propose.execute({ ...preference, scope: "project" }, ctx), { code: "MEMORY_INVALID_INPUT" });
  await assert.rejects(propose.execute(preference, { ...ctx, mode: "plan" }), { code: "PERMISSION_DENIED" });
  assert.equal((await propose.execute(preference, ctx)).duplicate, true);
  const savedGlobal = await propose.execute(secondPreference, ctx);
  assert.equal(savedGlobal.ok, true);
  assert.equal(savedGlobal.proposed, undefined);
  assert.equal(savedGlobal.memory.content, secondPreference.content);
  assert.equal((await runtime.invokePanelBridge(id, "memory.state")).proposals.length, 0);
  assert.equal((await recall.execute(query, ctx)).memories[0].content, preference.content);
  const [target] = (await recall.execute({ query: "bullet" }, ctx)).memories;
  assert.equal(target.content, secondPreference.content);
  const forget = { action: "delete", scope: "user", id: target.id, expectedRevision: target.revision };
  const padded = { ...forget, content: target.content, date: "2027-01-01", item: 1, limit: 1, query: "bullet", title: "" };
  await settings(false);
  await assert.rejects(propose.execute(preference, ctx), { code: "MEMORY_DISABLED" });
  await assert.rejects(execute(padded), { code: "MEMORY_DISABLED" });
  await settings(true);
  for (const mode of ["plan", "goal"]) {
    await assert.rejects(globalTool("memory").execute(padded, { ...ctx, mode }), { code: "PERMISSION_DENIED" });
  }
  await assert.rejects(execute({ ...padded, owner: "other" }), { code: "MEMORY_INVALID_INPUT" });
  await assert.rejects(execute({ ...padded, scope: "all" }), { code: "MEMORY_INVALID_INPUT" });
  await assert.rejects(execute({ ...padded, id: "" }), { code: "MEMORY_INVALID_INPUT" });
  await assert.rejects(execute({ ...padded, expectedRevision: undefined }), { code: "MEMORY_CONFLICT" });
  await assert.rejects(execute({ ...padded, id: first.memory.id }), { code: "MEMORY_NOT_FOUND" });
  await assert.rejects(execute({ ...padded, expectedRevision: target.revision + 1 }), { code: "MEMORY_CONFLICT" });
  assert.deepEqual((await execute(padded)).memory, { id: target.id, deleted: true });
  await runtime.unload(id);
  await load();
  const remaining = await globalTool("recall_user_memory").execute({ query: "" }, ctx);
  assert.deepEqual(remaining.memories.map((m) => m.content), [preference.content]);
  const replacement = await globalTool("propose_user_memory").execute(secondPreference, ctx);
  assert.notEqual(replacement.memory.id, target.id);
  assert.equal((await execute(forget)).duplicate, true);
  assert.equal((await globalTool("recall_user_memory").execute({ query: "bullet" }, ctx)).memories[0].id, replacement.memory.id);
});

test("runtime-only plan-safe registrations survive the child bridge", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-tool-registration-"));
  const previous = process.env.PI_DESKTOP_DATA_DIR;
  process.env.PI_DESKTOP_DATA_DIR = dataDir;
  const { PluginRuntime } = await import("../electron/main/plugin-runtime.ts");
  const runtime = new PluginRuntime({ hostEntry, spawnProcess });
  t.after(async () => {
    try { await runtime.unload("pi.browser"); }
    finally {
      if (previous === undefined) delete process.env.PI_DESKTOP_DATA_DIR;
      else process.env.PI_DESKTOP_DATA_DIR = previous;
      await rm(dataDir, { recursive: true, force: true });
    }
  });
  const path = join(pluginDir, "..", "pi.browser");
  const manifest = JSON.parse(await readFile(join(path, "manifest.json"), "utf8"));
  await runtime.loadFromPath(path, manifest.permissions);
  const browser = runtime.getTools().find((tool) => tool.pluginId === manifest.id);
  assert.deepEqual(browser.planSafeActions, ["navigate", "snapshot", "screenshot", "console"]);
  await assert.rejects(browser.execute({ action: "click" }, { sessionId: "fixture", mode: "plan" }), { code: "PERMISSION_DENIED" });
});
