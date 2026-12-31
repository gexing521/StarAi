import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { AgentSidecar, createHostQueueStore } from "@pi-desktop/host-runtime";
import { CANVAS_DEFAULT_MODELS, canvasVideoModels, IPC } from "@pi-desktop/shared";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { registerAgentIpc } = await import("../electron/main/ipc/agent-ipc.ts");
const { createAgentHostBridge } = await import("../electron/main/agent-host-bridge.ts");
const { createSessionCoordination } = await import("../electron/main/runtime/session-coordination.ts");
const { prepareStudioMedia, studioLaunch, studioModels, studioVideoTool } = await import("../electron/main/runtime/studio-turn.ts");
const studio = { ...CANVAS_DEFAULT_MODELS, providerId: "starai-managed-studio" };
const session = { id: "s", mode: "agent", permissionMode: "ask", messages: [], projectPath: "/story", providerId: "chat", modelId: "chat-model" };

test("canvas IPC launches with only the selected route and keeps the durable session intact", async () => {
  const handlers = new Map(), activeTurns = new Map(), launches = [], durable = [], calls = [];
  const coordination = createSessionCoordination({ activeTurns, getMainWindow: () => null, getViewingSessionId: () => null });
  const host = { async call(method, params) {
    if (method === "settings.get") return {};
    if (method === "session.get") return { session };
    if (method === "session.beginTurn") { durable.push(params); return { turnId: `t${durable.length}` }; }
    if (method === "session.appendMessage") return {};
    assert.fail(method);
  } };
  const sidecar = { setProjectInstructionRoot() {}, async call(method, params) {
    assert.equal(method, "agent.prompt"); calls.push(params); return { accepted: true, turnId: params.turnId };
  } };
  registerAgentIpc({ registrar: { handle: (key, handler) => handlers.set(key, handler) },
    modeRuns: { definitionForPrompt: async () => undefined, prepareTurn: async () => undefined },
    getHost: () => host, getSidecar: () => sidecar, getAgentHostBridge: () => null, logger: { app() {} },
    persistenceOutbox: {}, dataDir: "/unused", activeTurns, activeTurnUsages: new Map(), completionNoticeTurns: new Set(),
    approvedExecutionIdsBySession: new Map(), claimedExecutionSessions: new Map(),
    recordTurnStart: coordination.recordTurnStart, acquireSessionOperation: async () => () => {},
    resolveAgentRuntimeLaunch: async (sessionId, current, _settings, override) => {
      launches.push(override);
      const { providerId, modelId } = override ?? current;
      return { providerId, modelId, sidecarParams: { sessionId, mode: current.mode, provider: { id: providerId, modelId, modelConfig: { input: ["text"] } } } };
    },
    finishTurn: async () => {}, emitAgentEvent() {}, setNotificationViewingSessionId() {},
  });
  const prompt = handlers.get(IPC.invoke.agentPrompt);
  const request = { sessionId: session.id, content: "StarAI Drama / Job: test" };
  await prompt({ ...request, studio: { ...studio, mode: "goal", employeeRole: "hidden" } });
  assert.deepEqual(launches[0], { modelId: studio.modelId, providerId: studio.providerId, studio: true });
  assert.equal(calls[0].provider.modelId, "gpt-6.3-astra");
  assert.equal(durable[0].modelId, studio.modelId);
  assert.deepEqual(coordination.activeTurnModel("s").studio, studio);
  await prompt(request);
  assert.equal(launches[1], undefined);
  assert.equal(calls[1].provider.modelId, "chat-model");
  assert.equal(coordination.activeTurnModel("s").studio, undefined);
  assert.throws(() => studioLaunch(studio, { ...session, remoteWorkspace: {} }));
  assert.throws(() => studioModels({ ...studio, video: "minimax_h3_768p" }, "s"));
  assert.throws(() => studioModels({ ...studio, providerId: "" }, "s"));
});

test("Host authorizes the exact media request; billing approval and non-canvas defaults are never synthesized", async () => {
  let turn = { studio };
  const active = id => id === "s" ? turn : undefined;
  const gates = [], generated = [];
  const sidecar = Object.assign(Object.create(AgentSidecar.prototype), {
    localToolControllers: new Map(), localToolTimers: new Set(), prepareMedia: prepareStudioMedia(active),
    host: { call: async (method, params) => {
      assert.equal(method, "tools.execute"); gates.push(params.args);
      if (params.args.prompt === "expired") turn = undefined;
      return { ok: params.args.prompt !== "denied" };
    } },
  });
  const call = (toolName, args, sessionId = "s") => sidecar.runLocalTool(async input => {
    assert.deepEqual(input.args, gates.at(-1)); generated.push(input.args); return { ok: true };
  }, { sessionId, toolCallId: "job", args }, { sessionId, toolName, args });
  await call("GenerateImages", { items: [{ prompt: "one" }, { prompt: "two" }] });
  assert.deepEqual(generated[0].items.map(item => item.model), [studio.image, studio.image]);
  await call("GenerateVideo", { prompt: "video" });
  assert.deepEqual(generated[1], { prompt: "video", model: "minimax-h3" });
  await call("GenerateAudio", { prompt: "Hello", audio: ["source.wav"] });
  assert.deepEqual(generated[2], { prompt: "Hello", audio: ["source.wav"], model: studio.voice });
  await call("GenerateAudio", { prompt: "music", model: "starai-music" });
  assert.equal(generated[3].model, "starai-music");
  await call("GenerateVideo", { prompt: "normal" }, "elsewhere");
  assert.deepEqual(generated[4], { prompt: "normal" });
  assert.equal((await call("GenerateVideo", { prompt: "override", model: "minimax_h3_768p" })).ok, false);
  assert.equal((await call("GenerateVideo", { prompt: "denied" })).ok, false);
  await assert.rejects(call("GenerateVideo", { prompt: "expired" }), /expired/);
  assert.equal(generated.length, 5);
  assert.equal(gates.length, 7);
});

test("the selected video model is literal, even when discovery still advertises a retired route", async () => {
  const legacy = "minimax_h3_768p";
  assert.deepEqual(canvasVideoModels([legacy, "minimax-h3"]), ["minimax-h3"]);
  const discover = ids => studioVideoTool(() => ({ studio }), async () => ({ ok: true,
    content: { kind: "video-models", defaultModel: legacy, models: ids.map(model => ({ model })) } }))({ sessionId: "s" });
  for (const ids of [[], [legacy], ["another"]]) {
    const { content } = await discover(ids);
    assert.equal(content.defaultModel, null);
    assert.deepEqual(content.models, []);
  }
  assert.equal((await discover([legacy, studio.video])).content.defaultModel, "minimax-h3");
});

test("a queued canvas request keeps its binding and files through storage, priority and dispatch", async () => {
  const records = [], prompts = [];
  let busy = true;
  const host = { async call(method, params) {
    if (method === "session.get") return { session };
    if (method === "session.queuePush") { records.push(structuredClone(params)); return {}; }
    if (method === "session.queueList") return { entries: records };
    if (method === "session.queueRemove") return { removed: true };
    if (method === "session.queuePrioritize") return {};
    assert.fail(method);
  } };
  const bridge = createAgentHostBridge({ channels: IPC.invoke, getHost: () => host, isSessionBusy: () => busy,
    log() {}, async invoke(channel, [request]) { prompts.push({ channel, request }); return { accepted: true, turnId: "real" }; } });
  const attachments = [{ name: "a", path: "a", kind: "file" }];
  const queued = await bridge.queue.push({ sessionId: "s", content: "first", attachments, studio });
  const [restored] = await createHostQueueStore(() => host).listAll();
  assert.deepEqual(restored.studio, studio);
  assert.deepEqual(restored.attachments, attachments);
  await bridge.queue.prioritize(queued.id);
  assert.equal(prompts.length, 0);
  busy = false;
  bridge.agentHost.kick("s");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(prompts[0].channel, IPC.invoke.agentPrompt);
  assert.deepEqual(prompts[0].request.studio, studio);
  assert.deepEqual(prompts[0].request.attachments, attachments);
});

test("the video service sends minimax-h3 unchanged and never charges after catalog withdrawal", async t => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { createVideoGenerationTool } = await import("../electron/main/services/video-generation-service.ts");
  const dataDir = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "canvas-video-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const models = [{ model: "minimax-h3", min_seconds: 2, max_seconds: 12, default_seconds: 4, min_images: 0, max_images: 1,
    max_audio: 0, max_videos: 0, resolutions: ["720p"], ratios: ["16:9"] }];
  const sent = [];
  const tool = createVideoGenerationTool({ dataDir,
    getHost: () => ({ call: async method => method === "session.getScratchPath" ? { path: join(dataDir, "scratch", "s") } : { session: {} } }),
    getStarAi: () => ({ isSignedIn: async () => true, videoModels: () => models,
      studioMedia: { submit: async form => {
        sent.push(form.get("model"));
        return Response.json({ success: false, message: "Offline boundary" }, { status: 400 });
      } },
    }),
  });
  const { args } = prepareStudioMedia(() => ({ studio }))("s", "GenerateVideo", { prompt: "test" });
  const run = () => tool({ sessionId: "s", toolCallId: "video", args, signal: new AbortController().signal });
  await run();
  assert.deepEqual(sent, ["minimax-h3"]);
  models.length = 0;
  assert.equal((await run()).errorCode, "INVALID_ARGUMENT");
  assert.equal(sent.length, 1);
});
