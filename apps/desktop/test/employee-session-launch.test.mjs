import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { HostProcess } from "@pi-desktop/host-runtime";
import { EMPLOYEE_STARTER_PRESETS as presets, PREVIOUS_EMPLOYEE_STARTER_PRESETS as previous, RETIRED_STARTER_EMPLOYEE_IDS, highestSupportedThinkingLevel } from "@pi-desktop/shared";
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

test("real Host: all current starters seed; manual edits, disabled records, model pins, tools and deletions remain", options, async t => {
  const { host, seed } = await isolated(t);
  await seed();
  const roster = (await host.call("agents.list")).subagents;
  assert.equal(roster.length, 12);
  assert.equal(previous.length, 16);
  assert.ok(roster.every(row => row.permissionPreset === "auto" && row.thinkingLevel === "max"));
  assert.equal(roster.some(row => RETIRED_STARTER_EMPLOYEE_IDS.includes(row.id)), false);
  assert.ok(roster.every(row => row.model === undefined && !row.fallbackModels?.length));
  const first = roster.find(row => row.id === "suhe-pm");
  const body = (await host.call("agents.read", { id: first.id })).body;
  await host.call("agents.update", { id: first.id, subagent: { model: "manual/provider/gpt", thinkingLevel: "low" } });
  await host.call("agents.update", { id: "linche-designer", subagent: { fallbackModels: ["manual/first", "manual/second"] } });
  await host.call("agents.update", { id: "moran-art", subagent: { body: body + "\nPersonal instruction." } });
  await host.call("agents.setEnabled", { id: "xiazhi-writer", enabled: false });
  await host.call("agents.remove", { id: "wenxi-copywriter" });
  await seed();
  const after = (await host.call("agents.list")).subagents;
  assert.equal(after.length, 11);
  assert.equal(after.find(row => row.id === first.id)?.model, "manual/provider/gpt");
  assert.equal(after.find(row => row.id === first.id)?.thinkingLevel, "low");
  assert.deepEqual(after.find(row => row.id === "linche-designer")?.fallbackModels, ["manual/first", "manual/second"]);
  assert.match((await host.call("agents.read", { id: "moran-art" })).body, /Personal instruction/);
  assert.equal(after.find(row => row.id === "xiazhi-writer")?.enabled, false);
  assert.equal(after.some(row => row.id === "wenxi-copywriter"), false);
});

test("real Host: a release refreshes owned profiles once, preserving user records and saved teams", options, async t => {
  const { host, dataDir, seed } = await isolated(t);
  const markOldInstall = id => mkdir(join(dataDir, "agent-capabilities", "starter-employees-v1", id), { recursive: true });
  const legacy = (id, locale = "zh-CN") => starterEmployeeInput(previous.find(p => p.id === id), locale);
  const read = async id => host.call("agents.read", { id });
  const create = async subagent => (await host.call("agents.create", { subagent })).subagent;
  await create({ ...legacy("suhe-pm"), displayName: "Old label", body: "Edited by the owner",
    model: "manual/model", fallbackModels: ["manual/backup"], maxTokens: 500, thinkingLevel: "low", tools: ["Read"] });
  await host.call("agents.setEnabled", { id: "suhe-pm", enabled: false });
  await markOldInstall("suhe-pm");
  await create(legacy("luming-architect", "en"));
  const retired = await create(legacy("luoyin-mv"));
  const personal = await create({ name: "my-employee", description: "My work", body: "Custom prompt", tools: ["Read"] });
  const collision = await create({ name: "linche-designer", description: "My design", body: "My profile", tools: ["Read"] });
  // The old installer also wrote receipts for collisions. A receipt alone is insufficient.
  await markOldInstall(collision.id);
  const unchanged = await Promise.all([retired, personal, collision].map(r => readFile(r.path)));
  await seed();
  const { subagent, body } = await read("suhe-pm");
  const preset = presets.find(p => p.id === "suhe-pm");
  assert.equal(body.trim(), preset.body);
  assert.equal(subagent.displayName, preset.displayName);
  assert.equal(subagent.enabled, true);
  assert.equal(subagent.model, undefined);
  assert.deepEqual(subagent.fallbackModels ?? [], []);
  assert.equal(subagent.maxTokens, undefined);
  assert.equal(subagent.thinkingLevel, "max");
  assert.deepEqual(subagent.tools, starterEmployeeInput(preset, "zh-CN").tools);
  assert.equal((await read("luming-architect")).body.trim(), presets.find(p => p.id === "luming-architect").body);
  await host.call("agents.update", { id: preset.id, subagent: { body: "Later change" } });
  await seed();
  assert.equal((await read(preset.id)).body.trim(), "Later change");
  assert.deepEqual(await Promise.all([retired, personal, collision].map(r => readFile(r.path))), unchanged);
});

test("real Host: a raced update is skipped and retried on restart", options, async t => {
  const { host, dataDir, seed } = await isolated(t);
  const id = "suhe-pm";
  await host.call("agents.create", { subagent: starterEmployeeInput(previous.find(p => p.id === id), "zh-CN") });
  await mkdir(join(dataDir, "agent-capabilities", "starter-employees-v1", id), { recursive: true });
  let raced = false;
  const racingHost = { async call(method, params, timeout) {
    if (method === "agents.update" && params.id === id && !raced) {
      raced = true;
      await host.call("agents.update", { id, subagent: { body: "Edited concurrently" } });
    }
    return host.call(method, params, timeout);
  } };
  await seedStarterEmployees(racingHost, dataDir, "en", logger);
  assert.equal(raced, true);
  assert.equal((await host.call("agents.read", { id })).body.trim(), "Edited concurrently");
  await seed();
  assert.equal((await host.call("agents.read", { id })).body.trim(), presets.find(p => p.id === id).body);
});

const gpt = "gpt-6.3-astra", opus = "claude-opus-5-5", m4 = "minimax-m4";
function directory(accountId, top = "gpt顶级渠道[推荐]") {
  return [["vip用户gpt", gpt, 3], [top, gpt, .3], ["claude-ccmax[0注入现签]", opus, 1.3], ["minimax特价", m4, .1]]
    .map(([id, model, ratio], i) => ({ id, ratio, models: [model], chatModels: [model],
      providerId: "starai-managed-" + createHash("sha256").update(`${accountId}\0${id}`).digest("hex"),
      baseUrl: `http://127.0.0.1:${41000 + i}/v1`, secretValue: "local-fixture-only-not-a-real-key-" + i }));
}

test("real Host: direct chats, group speakers and delegates use GPT top while honoring explicit pins", options, async t => {
  const { host, dataDir, seed } = await isolated(t);
  await seed();
  const groups = directory("42");
  const publish = (accountId, rows) => host.call("providers.starAiConfigure", { accountId, groups: rows, forceDefault: true,
    selection: { group: rows[0].id, providerId: rows[0].providerId, model: gpt } });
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
  const retired = ["luoyin-mv", "tangli-pixel", "qifan-motion", "guchuan-board"];
  for (const preset of previous) {
    const role = parent.subagents.find(r => r.name === preset.id);
    if (retired.includes(preset.id)) {
      assert.equal(role, undefined, `new delegate should not be created for retired role ${preset.id}`);
      continue;
    }
    assert.deepEqual(role?.model, { providerId: groups[1].providerId, modelId: gpt }, preset.id);
    assert.equal(role.thinkingLevel, "max");
    assert.deepEqual(role.tools, ["Read", "Glob", "Grep", "Edit", "Write", "Bash", "BrowserPreview"]);
  }
  // Saved installations can still have these records, unlike a new installation.
  for (const p of previous.filter(p => retired.includes(p.id))) {
    await host.call("agents.create", { subagent: starterEmployeeInput(p, "zh-CN") });
  }
  for (const id of [...presets.map(p => p.id), ...retired]) {
    const { session } = await host.call("session.create", { mode: "agent", sessionKind: "employee", employeeId: id });
    const direct = await launch(session);
    const employee = (await host.call("agents.read", { id })).subagent;
    const grouped = await launch({ ...general, sessionKind: "group" }, groupEmployeeOverrides({ employee, overrideThinking: "max" }));
    for (const result of [direct, grouped]) {
      assert.equal(result.provider.id, groups[1].providerId, id);
      assert.equal(result.provider.modelId, gpt, id);
      assert.notEqual(highestSupportedThinkingLevel(result.provider.supportedThinkingLevels), "off", id);
    }
  }
  const { session: explicit } = await host.call("session.create", { mode: "agent", sessionKind: "employee", employeeId: "suhe-pm" });
  assert.equal((await launch({ ...explicit, providerId: groups[0].providerId, modelId: gpt })).provider.id, groups[0].providerId);
  await host.call("agents.update", { id: "suhe-pm", subagent: { model: `${groups[2].providerId}/${opus}` } });
  assert.equal((await launch(explicit)).provider.id, groups[2].providerId);
  await host.call("agents.update", { id: "suhe-pm", subagent: { model: "" } });
  await host.call("agents.update", { id: "linche-designer", subagent: { model: `${groups[3].providerId}/${m4}` } });
  assert.equal((await launch({ ...explicit, employeeId: "linche-designer" })).provider.modelId, m4);
  await host.call("agents.update", { id: "linche-designer", subagent: { model: "" } });
  await publish("43", directory("43", "gpt顶级渠道-Pro"));
  assert.equal((await launch({ ...explicit, employeeId: "linche-designer" })).provider.id, `starai-managed-${createHash("sha256").update("43\0gpt顶级渠道-Pro").digest("hex")}`);
  await host.call("providers.starAiSuspend");
  await assert.rejects(launch(explicit), { errorCode: "MODEL_NOT_CONFIGURED" });
});
