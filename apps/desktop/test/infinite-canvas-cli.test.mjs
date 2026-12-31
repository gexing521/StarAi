import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import { AgentSidecar, HostProcess } from "@pi-desktop/host-runtime";
import { IPC } from "@pi-desktop/shared";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";
import { builtinModeRuns } from "./helpers/builtin-mode-runs.mjs";
import { startCanvasCli, CANVAS_ORIGIN } from "../electron/main/infinite-canvas-cli.ts";
import { canvasMcp } from "../electron/main/infinite-canvas-mcp.ts";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { builtinSkills } = await import("../electron/main/builtin-skills.ts");
const { registerAgentIpc } = await import("../electron/main/ipc/agent-ipc.ts");
const { createHostRuntime } = await import("../electron/main/runtime/host.ts");
const { createSessionCoordination } = await import("../electron/main/runtime/session-coordination.ts");
const root = repositoryRoot();
const binaryPath = join(root, "target/debug/pi-desktop-host-core" + (process.platform === "win32" ? ".exe" : ""));

async function workspace(t) {
  const dataDir = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "canvas-cli-"));
  const projectPath = join(dataDir, "Test project");
  await mkdir(projectPath);
  const options = { dataDir, resources: join(root, "apps/desktop/resources"),
    executable: resolveElectronBinary(root).electronBinary, onExit() {}, onTarget() {} };
  const processes = [];
  t.after(async () => {
    canvasMcp.present();
    await Promise.all(processes.map(service => service.close()));
    await rm(dataDir, { recursive: true, force: true });
  });
  return { dataDir, projectPath, async start(input = {}) {
    const service = await startCanvasCli({ ...options, ...input });
    processes.push(service);
    return service;
  } };
}

function request(service, path, body) {
  return fetch(service.url + path, { headers: { authorization: `Bearer ${service.token}`, "content-type": "application/json" },
    ...(body && { method: "POST", body: JSON.stringify(body) }) });
}

test("offline CLI requires authentication, shares one profile library and releases its native lock", { timeout: 30_000 }, async t => {
  const { dataDir, start } = await workspace(t);
  const first = await start();
  assert.equal((await fetch(first.url + "/health")).status, 403);
  assert.equal((await fetch(first.url + "/mcp", { method: "POST" })).status, 403);
  assert.equal((await request(first, "/health")).status, 200);
  assert.equal((await request(first, "/api/plugins/install", {})).status, 404);
  assert.equal((await request(first, "/api/models/execute", {})).status, 404);
  const ws = new WebSocket(first.url.replace("http:", "ws:") + "/events?clientId=test", { origin: CANVAS_ORIGIN });
  await once(ws, "error");
  await assert.rejects(start(), /stopped before readiness/);
  const save = await fetch(first.url + "/api/storage/state/fixture", { method: "PUT",
    headers: { authorization: `Bearer ${first.token}`, "content-type": "application/json" },
    body: JSON.stringify({ clientId: "fixture", value: "first project" }) });
  assert.ok(save.ok);
  await first.close();
  assert.ok(!existsSync(join(dataDir, "infinite-canvas", ".shared", ".canvas.url")));
  const restored = await start();
  assert.notEqual(restored.id, first.id);
  assert.equal((await (await request(restored, "/api/storage/state/fixture")).json()).value, "first project");
});

test("first open merges old boards, media and catalogs once without changing the originals", async t => {
  const { dataDir, start } = await workspace(t);
  const root = join(dataDir, "infinite-canvas");
  const shared = join(root, ".shared");
  const original = join(root, "a".repeat(64));
  const nodes = Array.from({ length: 18 }, (_, i) => ({ id: "n" + i }));
  const connections = nodes.slice(1).map((node, i) => ({ fromNodeId: nodes[i].id, toNodeId: node.id }));
  const bytes = Buffer.from([1, 2, 3]);
  for (const [directory, id] of [[original, "one"], [join(root, "unassigned"), "two"]]) {
    for (const name of ["projects", "library", "assets/images", "scripts"]) {
      await mkdir(join(directory, name), { recursive: true });
    }
    const row = (key, value) => JSON.stringify({ key, value });
    await writeFile(join(directory, "projects", id + ".json"), row(id, { id, nodes, connections }));
    await writeFile(join(directory, "assets/images", "frame.json"), row("frame", { mime: "image/png" }));
    await writeFile(join(directory, "assets/images", "frame.png"), bytes);
    await writeFile(join(directory, "library/state.json"), row("state", { version: 0, state: { assets: [{ id }] } }));
    await writeFile(join(directory, "scripts/state.json"), row("state", { version: 0, state: { scripts: [] } }));
    await writeFile(join(directory, ".canvas.url"), "stale");
  }
  const service = await start();
  const read = async path => (await request(service, "/api/storage/" + path)).json();
  assert.deepEqual((await read("projects")).map(row => row.key).sort(), ["one", "two"]);
  assert.deepEqual((await read("projects/one")).value, { id: "one", nodes, connections });
  assert.deepEqual((await read("library/state")).value.state.assets.map(asset => asset.id).sort(), ["one", "two"]);
  assert.deepEqual(Buffer.from(await (await request(service, "/api/assets/images/frame")).arrayBuffer()), bytes);
  assert.ok(!existsSync(join(shared, ".canvas.url")));
  await service.close();
  await rm(join(shared, "projects/one.json"));
  const reopened = await start();
  assert.equal(await (await request(reopened, "/api/storage/projects/one")).json(), null);
  assert.deepEqual(JSON.parse(await readFile(join(original, "projects/one.json"), "utf8")).value.nodes, nodes);
  assert.equal(JSON.parse(await readFile(join(original, "library/state.json"), "utf8")).value.state.assets.length, 1);
});

test("a failed import publishes nothing and retries from the intact originals", async t => {
  const { dataDir, start } = await workspace(t);
  const root = join(dataDir, "infinite-canvas");
  const target = join(root, ".shared");
  const first = join(root, "a".repeat(64), "projects");
  const second = join(root, "b".repeat(64), "projects");
  await mkdir(first, { recursive: true });
  await mkdir(second, { recursive: true });
  const source = join(first, "board.json");
  const conflict = join(second, "board.json");
  await writeFile(source, JSON.stringify({ key: "board", value: { id: "board" } }));
  await writeFile(conflict, "different");
  await assert.rejects(start(), /Conflicting canvas storage IDs/);
  assert.ok(!existsSync(target));
  assert.equal(await readFile(conflict, "utf8"), "different");
  await rm(conflict);
  if (process.platform !== "win32") {
    await symlink(source, conflict);
    await assert.rejects(start(), /Invalid canvas storage entry/);
    assert.ok(!existsSync(target));
    await rm(conflict);
  }
  const service = await start();
  assert.equal((await (await request(service, "/api/storage/projects/board")).json()).value.id, "board");
});

test("opening prompt cannot follow a cancelled, closed, timed out or replaced view", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => canvasMcp.present());
  const binding = { sessionId: "a", projectPath: null, projectId: "one", clientId: "first", visible: () => true };
  const unavailable = { canvasWorkflow: "unavailable" };
  for (const retire of [() => canvasMcp.cancel("a"), () => canvasMcp.present(),
    () => canvasMcp.beginOpening("b"), () => canvasMcp.beginOpening("a"),
    () => t.mock.timers.tick(20_000), () => canvasMcp.present(binding)]) {
    canvasMcp.beginOpening("a");
    assert.equal(canvasMcp.preparePrompt("b"), undefined);
    const first = canvasMcp.preparePrompt("a")("retired", { sidecarParams: {} }, "", []);
    retire();
    canvasMcp.present({ ...binding, clientId: "replacement" });
    assert.deepEqual(await first, unavailable);
  }
  canvasMcp.beginOpening(null);
  assert.equal(canvasMcp.preparePrompt("a"), undefined);
});

// Simulate only the wire provider and the browser's response to a CLI event.
// The Electron suite separately exercises the actual upstream editor.
test("board prompt → Agent sidecar → Rust permissions → official MCP → bound client → model", {
  timeout: 90_000, skip: !existsSync(binaryPath) && "Requires debug host-core",
}, async t => {
  const { dataDir, projectPath, start } = await workspace(t);
  const env = { HOME: dataDir, USERPROFILE: dataDir, PI_DESKTOP_AGENTS_DIR: join(dataDir, ".agents"), PATH: process.env.PATH };
  const host = new HostProcess({ binaryPath, dataDir, env, onStderr() {} });
  const sidecar = new AgentSidecar({ launch: { command: process.execPath, args: [join(root, "packages/agent-runtime/dist/sidecar.js")], env }, onStderr() {} });
  t.after(async () => { await sidecar.dispose(); await host.dispose(); });
  await host.handshake();
  sidecar.setHost(host);
  const { session: { id: sessionId } } = await host.call("session.create", { mode: "agent", canvasId: "fixture-board" });
  const { session: ordinary } = await host.call("session.create", { mode: "agent", projectPath });
  await host.call("session.configure", { id: sessionId, mode: "agent", permissionMode: "auto" });
  const activeTurns = new Map();
  const coordination = createSessionCoordination({ activeTurns, getMainWindow: () => null, getViewingSessionId: () => null });
  const logger = { app() {}, flushChild() {} };
  createHostRuntime({ runtimeState: { host, sidecar }, logger, dataDir, activeTurns, sessionProjects: new Map([[sessionId, null]]),
    activeToolCalls: new Map(), plugins: { getTools: () => [], drainToasts: () => [] }, sendToRenderer() {},
    isQuitting: () => true, isTurnDispatchable: coordination.isTurnDispatchable }).wireHost(host);
  const published = Promise.withResolvers();
  const service = await start({ onTarget: (_, clientId, projectId) => published.resolve({ clientId, projectId }) });
  const clientId = crypto.randomUUID();
  const projectId = "fixture-board";
  const socket = new WebSocket(service.url.replace("http:", "ws:") + "/events?clientId=" + clientId, service.socketKey, { origin: CANVAS_ORIGIN });
  t.after(() => socket.terminate());
  await once(socket, "message");
  assert.ok((await request(service, "/canvas/state?clientId=" + clientId, { snapshot: { projectId, title: "Test" } })).ok);
  const binding = { service, ...await published.promise, sessionId, projectPath: null, visible: () => true };
  assert.equal(await canvasMcp.connect(binding), true);
  const launch = { sidecarParams: { pluginTools: [{ name: "mcp_extra_search", mcpServerId: "extra" }] } };
  assert.deepEqual(await canvasMcp.preparePrompt(sessionId)("mismatch", launch, dataDir, [], null, "another"),
    { canvasWorkflow: "unavailable" });
  const selected = await canvasMcp.preparePrompt(sessionId)("explicit", launch, dataDir, [], {
    mcpServerIds: ["extra"], mcpToolNames: ["mcp_extra_search"],
  });
  assert.deepEqual(selected.mcpServerIds, ["extra", "0canvas"]);
  assert.equal(selected.mcpToolNames.length, 14);
  assert.ok(selected.mcpToolNames.includes("mcp_0canvas_canvas_insert_media"));
  const strictCall = args => canvasMcp.call({ sessionId, turnId: "explicit", mode: "agent",
    toolName: "mcp_0canvas_canvas_get_state", args }, null, () => true);
  for (const wrong of ["wrong", " " + projectId, 0, false]) {
    await assert.rejects(strictCall({ projectId: wrong }), /CANVAS_CHANGED/);
  }
  const placeholders = { projectId: "", ids: [], types: [], groupId: "", keyword: "",
    includeConnections: false, selectedOnly: false, offset: 0 };
  const filters = { ids: ["node"], types: ["text"], groupId: "group", keyword: "note", selectedOnly: true };
  for (const [input, expected] of [
    [placeholders, { includeConnections: false, selectedOnly: false, offset: 0 }],
    [{ projectId: null, selectedOnly: null, keyword: null }, {}],
    [{ projectId: "  " }, {}],
    [{ projectId, ...filters }, filters],
  ]) {
    const wire = once(socket, "message").then(async ([raw]) => {
      const { data } = JSON.parse(raw.toString());
      assert.equal(data.projectId, projectId);
      assert.deepEqual(data.input, expected);
      await request(service, "/canvas/result?clientId=" + clientId, {
        requestId: data.requestId, result: { projectId, nodes: [] },
      });
    });
    await Promise.all([strictCall(input), wire]);
  }
  for (const code of ["CANVAS_DISCONNECTED", "CANVAS_NOT_OPEN", "CANVAS_CHANGED", "INVALID_ARGUMENTS"]) {
    const wire = once(socket, "message").then(async ([raw]) => {
      const { data } = JSON.parse(raw.toString());
      const response = await request(service, "/canvas/result?clientId=" + clientId, {
        requestId: data.requestId, error: { code, message: "Fixture editor error" },
      });
      assert.ok(response.ok);
    });
    const expected = code === "INVALID_ARGUMENTS" ? { code: "TOOL_FAILED" } : { errorCode: "CANVAS_CHANGED" };
    await Promise.all([assert.rejects(strictCall({}), expected), wire]);
  }
  for (const cancel of [true, false]) {
    const message = once(socket, "message");
    const pending = strictCall({});
    const [raw] = await message;
    const { data } = JSON.parse(raw.toString());
    if (cancel) canvasMcp.cancel(sessionId);
    else canvasMcp.present();
    await assert.rejects(pending, cancel ? { code: "TOOL_ABORTED" } : { errorCode: "CANVAS_CHANGED" });
    await request(service, "/canvas/result?clientId=" + clientId, { requestId: data.requestId, result: {} });
    canvasMcp.present(binding);
    await canvasMcp.preparePrompt(sessionId)("explicit", launch, dataDir, []);
  }
  const retired = canvasMcp.preparePrompt(sessionId);
  canvasMcp.present();
  assert.deepEqual(await retired("expired", launch, dataDir, []), { canvasWorkflow: "unavailable" });
  let done = Promise.withResolvers();
  const timer = setTimeout(() => done.reject(Error("No tool result returned to the fixture provider")), 45_000);
  t.after(() => clearTimeout(timer));
  socket.on("message", async raw => {
    try {
      const { type, data } = JSON.parse(raw.toString());
      if (type !== "tool_call") return;
      assert.equal(data.projectId, projectId);
      assert.equal(data.name, "canvas_get_state");
      assert.ok(count < mismatchRequest, "The remaining call must not reach the editor after a target mismatch");
      const response = await request(service, "/canvas/result?clientId=" + clientId, {
        requestId: data.requestId, result: { projectId, title: "CLI round trip", nodes: [] },
      });
      assert.ok(response.ok);
    } catch (error) { done.reject(error); }
  });
  const mismatchRequest = 7;
  let count = 0;
  const errors = [];
  const directorId = "pi-desktop/manju-laoli";
  let directorEnabled = true;
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const names = body.tools.map(tool => tool.function.name);
      const name = "mcp_0canvas_canvas_get_state";
      const system = body.messages.filter(row => ["system", "developer"].includes(row.role)).map(row => row.content).join("\n");
      assert.ok(names.includes("Read") && names.includes("Bash"));
      assert.ok(system.includes("Fixture persona") && system.includes("Fixture appendix") && system.includes("fixture/editing"));
      const editor = count < 2 || count >= 4;
      const creative = editor && directorEnabled;
      assert.equal(system.split("## 先锁素材，再编排镜头").length - 1, creative ? 1 : 0,
        "Only connected editors with the built-in enabled receive its creative guidance once");
      assert.equal(system.includes("80/15/5"), creative);
      assert.equal(system.includes("连续性限制"), creative);
      assert.equal(system.includes(directorId), directorEnabled);
      assert.ok(!body.messages.some(row => row.role === "user" && JSON.stringify(row.content).includes("80/15/5")));
      if (editor) {
        assert.ok(system.includes("Infinite Canvas workflow"), "No canvas operating instructions in provider request");
        for (const term of ["selectedOnly", "referenceNodeIds", "autoRun", "submittedNodeIds", "generation_get_status",
          "left to right", "omit x, y, position", "sources before targets", "includeConnections:true", "move_nodes",
          "20 seconds for images", "60 seconds for videos", "Manual requests submit immediately", "5-second withdrawal",
          "cannot be cancelled", "never retry automatically", "localPath", "exportMedia"]) {
          assert.ok(system.includes(term), `Missing workflow rule: ${term}`);
        }
        assert.ok(names.includes(name));
        const state = body.tools.find(tool => tool.function.name === name);
        assert.match(state.function.parameters.properties.projectId.description, /automatically/);
        assert.ok(body.tools.find(tool => tool.function.name.endsWith("_canvas_insert_media"))?.function.parameters.properties.localPath);
      } else {
        assert.ok(!system.includes("Infinite Canvas workflow") && !names.includes(name));
        assert.equal(system.includes("Canvas editor unavailable"), count === 2);
      }
      const declarations = system + JSON.stringify(body.tools);
      for (const term of ["GenerateImages", "GenerateVideo", "GenerateAudio", "pi-desktop/imagegen", "models.generateImages"]) {
        assert.equal(declarations.includes(term), count === 3, `Wrong visibility for ${term} on request ${count}`);
      }
      assert.ok(!JSON.stringify(body).includes(service.token));
      res.writeHead(200, { "content-type": "text/event-stream" });
      const emit = (delta, finish_reason = null) => res.write("data: " + JSON.stringify({
        id: "fixture-" + count, object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }],
      }) + "\n\n");
      if (!count++) {
        emit({ role: "assistant", tool_calls: [{ index: 0, id: "read-board", type: "function", function: { name, arguments: JSON.stringify(placeholders) } }] });
        emit({}, "tool_calls");
      } else if (count === 2) {
        const result = body.messages.find(row => row.role === "tool" && row.tool_call_id === "read-board");
        assert.match(JSON.stringify(result?.content), /CLI round trip/);
        emit({ role: "assistant", content: "Read the canvas." });
        emit({}, "stop");
      } else if (count === mismatchRequest) {
        // A model may propose another call in the same batch, before seeing the failure.
        emit({ role: "assistant", tool_calls: ["another-board", projectId].map((id, index) => ({
          index, id: "changed-" + index, type: "function", function: { name, arguments: JSON.stringify({ projectId: id }) },
        })) });
        emit({}, "tool_calls");
      } else {
        emit({ role: "assistant", content: "Understood." });
        emit({}, "stop");
      }
      res.end("data: [DONE]\n\n");
    } catch (error) { res.end(); done.reject(error); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const provider = { id: "fixture", name: "Offline", modelId: "fixture", authKind: "none", apiStyle: "chat_completions",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, supportsReasoning: false, supportedThinkingLevels: ["off"] };
  const commandShell = (await host.call("commandShells.list")).effective;
  const handlers = new Map();
  registerAgentIpc({ registrar: { handle: (key, fn) => handlers.set(key, fn) }, getHost: () => host, getSidecar: () => sidecar,
    getAgentHostBridge: () => null, dataDir, activeTurns, activeTurnUsages: new Map(), logger, modeRuns: builtinModeRuns,
    isTurnDispatchable: coordination.isTurnDispatchable,
    canvas: canvasMcp, recordTurnStart: coordination.recordTurnStart, acquireSessionOperation: async () => () => {},
    resolveAgentRuntimeLaunch: async id => ({ providerId: provider.id, modelId: provider.modelId,
      sidecarParams: { sessionId: id, projectPath: id === ordinary.id ? projectPath : undefined, commandShell, mode: "agent", provider, pluginTools: [], codemodeEnabled: true,
        pluginSkills: [...builtinSkills({ disabledIds: directorEnabled ? [] : [directorId] }),
          { id: "fixture/editing", name: "Editing" }],
        customSystemPrompt: { replace: "Fixture persona", append: "Fixture appendix" } } }),
    finishTurn: async () => {}, emitAgentEvent() {}, setNotificationViewingSessionId() {},
  });
  sidecar.onNotification((method, { event }) => {
    if (method !== "agent.event") return;
    if (event.type === "error") {
      if (count === mismatchRequest && event.error.code === "CANVAS_CHANGED") errors.push(event.error);
      else done.reject(Error(event.error.message));
    }
    if (event.type === "agent_end") done.resolve();
  });
  canvasMcp.beginOpening(sessionId);
  const admission = handlers.get(IPC.invoke.agentPrompt)({ sessionId, viewingSessionId: sessionId, content: "Read my open canvas" });
  canvasMcp.present(binding);
  const turn = await admission;
  await done.promise;
  assert.equal(count, 2);
  assert.equal(turn.turnId, activeTurns.get(sessionId));
  await host.call("session.endTurn", { turnId: turn.turnId, status: "completed", createNotification: false });
  for (const gallery of [true, false]) {
    activeTurns.clear();
    canvasMcp.present();
    const id = gallery ? sessionId : ordinary.id;
    done = Promise.withResolvers();
    const followUp = await handlers.get(IPC.invoke.agentPrompt)({ sessionId: id, viewingSessionId: id, content: "What now?" });
    await done.promise;
    await host.call("session.endTurn", { turnId: followUp.turnId, status: "completed", createNotification: false });
  }
  assert.equal(count, 4);
  activeTurns.clear();
  canvasMcp.present(binding);
  for (const enabled of [true, false]) {
    directorEnabled = enabled;
    done = Promise.withResolvers();
    const draft = await handlers.get(IPC.invoke.agentPrompt)({
      sessionId, viewingSessionId: sessionId, content: "Plan the next shot without rendering",
    });
    await done.promise;
    await host.call("session.endTurn", { turnId: draft.turnId, status: "completed", createNotification: false });
    activeTurns.clear();
  }
  directorEnabled = true;
  done = Promise.withResolvers();
  const changed = await handlers.get(IPC.invoke.agentPrompt)({ sessionId, viewingSessionId: sessionId, content: "Check this board" });
  await done.promise;
  assert.equal(count, mismatchRequest, "A changed board must stop the turn without another provider request");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].retriable, true);
  await host.call("session.endTurn", { turnId: changed.turnId, status: "error", createNotification: false });
  socket.close();
  await once(socket, "close");
  await sidecar.dispose();
  await host.dispose();
});
