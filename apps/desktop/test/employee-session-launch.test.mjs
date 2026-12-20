import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { HostProcess } from "@pi-desktop/host-runtime";
import { EMPLOYEE_STARTER_PRESETS as presets, highestSupportedThinkingLevel } from "@pi-desktop/shared";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { starterEmployeeInput } = await import("../common/starter-employee-input.ts");
const { seedStarterEmployees } = await import("../electron/main/services/starter-employees.ts");
const { createSessionLaunchRuntime } = await import("../electron/main/runtime/session-launch.ts");
const { createProviderCatalogRuntime } = await import("../electron/main/runtime/provider-catalog.ts");
const { groupEmployeeOverrides } = await import("../electron/main/runtime/session-employee.ts");
const { ModelsDevCatalog } = await import("../electron/main/models-dev-catalog.ts");
const binaryPath = fileURLToPath(new URL("../../../target/debug/pi-desktop-host-core" + (process.platform === "win32" ? ".exe" : ""), import.meta.url));
const options = { skip: existsSync(binaryPath) ? false : "Requires a local debug build of host-core" };
const logger = { app() {} };
async function isolated(t) {
  const dataDir = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "employee-launch-"));
  const host = new HostProcess({ binaryPath, dataDir, onStderr() {},
    env: { HOME: dataDir, USERPROFILE: dataDir, PI_DESKTOP_AGENTS_DIR: join(dataDir, ".agents") } });
  t.after(async () => { await host.dispose(); await rm(dataDir, { recursive: true, force: true }); });
  await host.handshake();
  assert.deepEqual((await host.call("agents.list")).subagents, []);
  return { host, dataDir, seed: () => seedStarterEmployees(host, dataDir, "zh-CN", logger) };
}

test("upgrade changes only unmodified starter effort once, including English profiles", options, async t => {
  const { host, seed } = await isolated(t);
  const before = new Map();
  for (const [i, preset] of presets.entries()) {
    const input = starterEmployeeInput(preset, i % 2 ? "en" : "zh-CN");
    input.thinkingLevel = [2, 3, 4].includes(i) ? "medium" : "high";
    if (i === 5) input.body = "Personal instructions";
    if (i === 6) input.avatarImage = "personal.webp";
    if (i === 7) input.enabled = false;
    if (i === 8) input.model = "mine/favorite";
    if (i === 9) input.thinkingLevel = "low";
    if (i === 11) input.tools = ["Read"];
    const { subagent } = await host.call("agents.create", { subagent: input });
    const raw = await readFile(subagent.path, "utf8");
    if (i === 10) await writeFile(subagent.path, raw.replace("---\n", "---\ncustom: kept\n"));
    before.set(preset.id, await readFile(subagent.path, "utf8"));
  }
  await seed();
  for (const [i, preset] of presets.entries()) {
    const { subagent } = await host.call("agents.read", { id: preset.id });
    const expected = before.get(preset.id);
    assert.equal(await readFile(subagent.path, "utf8"), i >= 5 && i <= 11 ? expected :
      expected.replace(/thinkingLevel: (high|medium)/, "thinkingLevel: max"), preset.id);
  }
  await host.call("agents.update", { id: presets[0].id, subagent: { thinkingLevel: "high" } });
  await host.call("agents.remove", { id: presets[1].id });
  await seed();
  assert.equal((await host.call("agents.list")).subagents.length, 15);
  assert.equal((await host.call("agents.read", { id: presets[0].id })).subagent.thinkingLevel, "high");
});

test("existing auto starters migrate xhigh once without restoring permissions, pins or deleted roles", options, async t => {
  const { host, dataDir, seed } = await isolated(t);
  const original = new Map();
  for (const [i, preset] of presets.entries()) {
    for (const receipt of ["starter-employees-v1", "starter-auto-v1"]) {
      await mkdir(join(dataDir, "agent-capabilities", receipt, preset.id), { recursive: true });
    }
    if (i === 5) continue;
    const input = { ...starterEmployeeInput(preset, i % 2 ? "en" : "zh-CN"), thinkingLevel: "xhigh" };
    if (i === 6) input.model = "manual/claude-opus-5-5";
    if (i === 7) input.thinkingLevel = "low";
    if (i === 8) input.body = "Personal instructions";
    if (i === 9) { input.permissionPreset = "readonly"; input.tools = ["Read", "Glob", "Grep"]; }
    if (i === 10) input.enabled = false;
    const { subagent } = await host.call("agents.create", { subagent: input });
    original.set(preset.id, await readFile(subagent.path, "utf8"));
  }
  await seed();
  const roster = (await host.call("agents.list")).subagents;
  assert.equal(roster.length, 15);
  for (const [i, preset] of presets.entries()) {
    const row = roster.find(r => r.id === preset.id);
    if (i === 5) { assert.equal(row, undefined); continue; }
    const before = original.get(row.id);
    assert.equal(await readFile(row.path, "utf8"), i >= 6 && i <= 10 ? before :
      before.replace("thinkingLevel: xhigh", "thinkingLevel: max"), row.id);
  }
  await host.call("agents.update", { id: presets[0].id, subagent: { thinkingLevel: "xhigh" } });
  await seed();
  assert.equal((await host.call("agents.read", { id: presets[0].id })).subagent.thinkingLevel, "xhigh");
});

const m4 = "minimax-m4";
const gpt = "gpt-6.3-astra", opus = "claude-opus-5-5", neon = "gemini-4-neon", flash = "deepseek-v4.1-flash";
function directory(accountId) {
  return [["vip用户gpt", gpt, 3], ["gpt顶级渠道[推荐]", gpt, .3], ["claude-ccmax[0注入现签]", opus, 1.3],
    ["Gemini稳定分组-高缓", neon, 1.4], ["DeepSeek【自建】", flash, .3], ["Deepseek【官key】", flash, .5],
    ["Claude[Quick渠道超高智商][推荐]", opus, .5], ["minimax官key", "MiniMax-M4", 2], ["minimax特价", m4, .1]]
    .map(([id, model, ratio], i) => ({ id, ratio, models: [model], chatModels: [model],
      providerId: "starai-managed-" + createHash("sha256").update(`${accountId}\0${id}`).digest("hex"),
      baseUrl: `http://127.0.0.1:${41000 + i}/v1`, secretValue: "local-fixture-only-not-a-real-key-" + i }));
}

test("real Host: direct sessions, group speakers and delegated roles bind the same live account routes", options, async t => {
  const { host, dataDir, seed } = await isolated(t);
  await seed();
  const roster = (await host.call("agents.list")).subagents;
  assert.equal(roster.length, 16);
  assert.ok(roster.every(row => row.permissionPreset === "auto" && row.tools.includes("Bash")));
  assert.ok(roster.every(row => row.thinkingLevel === "max"));
  const publish = (accountId, groups) => host.call("providers.starAiConfigure", { accountId, groups, forceDefault: true,
    selection: { group: groups[0].id, providerId: groups[0].providerId, model: gpt } });
  const groups = directory("42");
  await publish("42", groups);
  const modelsDevCatalog = new ModelsDevCatalog({ catalogPath: fileURLToPath(new URL("../resources/models.dev/api.json", import.meta.url)) });
  const runtime = createSessionLaunchRuntime({
    ...createProviderCatalogRuntime({ modelsDevCatalog, getHost: () => host }), modelsDevCatalog,
    runtimeState: { host }, dataDir, logger, sessionProjects: new Map(), vendorOAuth: {},
    userMcp: { setRecords() {}, toolsForProject: async () => [] },
    plugins: { listLoaded: () => [], getSkills: () => [], getTools: () => [], getAgentExtensions: () => [] },
    getWorkspacePath: () => null, pluginActiveInProject: () => true,
  });
  const launch = async (session, overrides) => (await runtime.resolveAgentRuntimeLaunch(session.id, session,
    await host.call("settings.get"), overrides)).sidecarParams;
  const general = { id: "general", providerId: groups[0].providerId, modelId: gpt, thinkingLevel: "low" };
  const parent = await launch(general);
  const expected = new Map([[gpt, 1], [neon, 3], [flash, 5]]);
  for (const preset of presets) {
    const role = parent.subagents.find(r => r.name === preset.id);
    const modelId = preset.recommendedModelHint;
    const providerId = groups[expected.get(modelId)].providerId;
    assert.deepEqual(role?.model, { providerId, modelId }, preset.id);
    assert.equal(role.thinkingLevel, "max");
    assert.deepEqual(role.tools, ["Read", "Glob", "Grep", "Edit", "Write", "Bash", "BrowserPreview"]);
    assert.equal(parent.subagentProviders[`${providerId}/${modelId}`]?.id, providerId);
  }
  const sessions = [];
  for (const [employeeId, i] of [["chenmo-engineer", 1], ["linche-designer", 3], ["wenxi-copywriter", 3], ["zhouyan-researcher", 5],
    ["luoyin-mv", 3], ["tangli-pixel", 3], ["suhe-pm", 3], ["shenyan-director", 3], ["moran-art", 3], ["guchuan-board", 3]]) {
    const { session } = await host.call("session.create", { mode: "agent", sessionKind: "employee", employeeId });
    assert.equal(session.thinkingLevel, "off");
    sessions.push(session);
    const employee = roster.find(r => r.id === employeeId);
    const direct = await launch(session);
    const group = await launch({ ...general, sessionKind: "group" }, groupEmployeeOverrides({ employee, overrideThinking: employee.thinkingLevel }));
    for (const result of [direct, group]) {
      assert.equal(result.provider.id, groups[i].providerId);
      assert.equal(result.provider.modelId, groups[i].models[0]);
      const levels = result.provider.supportedThinkingLevels;
      const effort = highestSupportedThinkingLevel(levels);
      assert.equal(result.thinkingLevel, effort, employeeId);
      assert.notEqual(effort, "off", employeeId);
      if (i === 5) assert.equal(effort, "max");
      if (i === 3) assert.equal(effort, "xhigh", employeeId);
    }
    t.diagnostic(`${employeeId}: ${groups[i].id} / ${direct.thinkingLevel}`);
  }
  const manual = await launch({ ...sessions[0], ...general });
  assert.equal(manual.provider.id, general.providerId);
  assert.equal(manual.thinkingLevel, "low");
  await host.call("agents.update", { id: "chenmo-engineer", subagent: { thinkingLevel: "off", model: `${groups[2].providerId}/${opus}` } });
  const pinned = await launch(sessions[0]);
  assert.equal(pinned.provider.id, groups[2].providerId);
  assert.equal(pinned.thinkingLevel, "off");
  await host.call("agents.update", { id: "chenmo-engineer", subagent: { thinkingLevel: "max", model: "" } });
  await host.call("agents.update", { id: "linche-designer", subagent: { model: `${groups[8].providerId}/${m4}` } });
  assert.equal((await launch(sessions[1])).provider.modelId, m4);
  await host.call("agents.update", { id: "linche-designer", subagent: { model: "" } });
  assert.equal((await launch(sessions[1])).provider.id, groups[3].providerId);
  const next = directory("43");
  next[4].ratio = 1.5;
  await publish("43", next.filter((_, i) => i !== 1 && i !== 3));
  assert.equal((await launch(sessions[1])).provider.id, next[0].providerId);
  assert.equal((await launch(sessions[3])).provider.id, next[4].providerId);
  assert.equal((await launch(sessions[0])).provider.id, next[0].providerId);
  await host.call("providers.starAiSuspend");
  await assert.rejects(launch(sessions[0]), { errorCode: "MODEL_NOT_CONFIGURED" });
});

test("v1 receipts migrate original permissions once, never resurrect deleted staff or overwrite custom tools", options, async t => {
  const { toolsForEmployeePermissionPreset } = await import("@pi-desktop/shared");
  const { host, seed, dataDir } = await isolated(t);
  for (const [i, preset] of presets.entries()) {
    await mkdir(join(dataDir, "agent-capabilities", "starter-employees-v1", preset.id), { recursive: true });
    if (i === 5) continue;
    const input = starterEmployeeInput(preset, i % 2 ? "en" : "zh-CN");
    input.thinkingLevel = "xhigh";
    input.permissionPreset = i === 1 ? "edit" : i === 3 ? "auto" : "readonly";
    input.tools = toolsForEmployeePermissionPreset(input.permissionPreset);
    if (i === 6) input.tools = ["Read"];
    if (i === 7) input.body = "custom";
    if (i === 8) input.model = "manual/mine";
    if (i === 9) input.enabled = false;
    await host.call("agents.create", { subagent: input });
  }
  await seed();
  const roster = (await host.call("agents.list")).subagents;
  assert.equal(roster.length, 15);
  for (const [i, preset] of presets.entries()) {
    const emp = roster.find(r => r.id === preset.id);
    if (i === 5) { assert.equal(emp, undefined); continue; }
    assert.equal(emp.permissionPreset, i >= 6 && i <= 9 ? "readonly" : "auto", preset.id);
    if (i === 8) assert.equal(emp.model, "manual/mine");
    if (i === 6) assert.deepEqual(emp.tools, ["Read"]);
    else assert.deepEqual(emp.tools, toolsForEmployeePermissionPreset(emp.permissionPreset));
  }
  await host.call("agents.update", { id: presets[0].id, subagent: { permissionPreset: "readonly", tools: toolsForEmployeePermissionPreset("readonly") } });
  await seed();
  assert.equal((await host.call("agents.read", { id: presets[0].id })).subagent.permissionPreset, "readonly");
});
