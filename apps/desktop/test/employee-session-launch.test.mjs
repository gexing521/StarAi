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
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { createSessionLaunchRuntime } = await import("../electron/main/runtime/session-launch.ts");
const { createProviderCatalogRuntime } = await import("../electron/main/runtime/provider-catalog.ts");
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
  return { host, dataDir };
}

const gpt = "gpt-6.3-astra", opus = "claude-opus-5-5", m4 = "minimax-m4";
function directory(accountId, top = "gpt顶级渠道[推荐]") {
  return [["vip用户gpt", gpt, 3], [top, gpt, .3], ["claude-ccmax[0注入现签]", opus, 1.3], ["minimax特价", m4, .1]]
    .map(([id, model, ratio], i) => ({ id, ratio, models: [model], chatModels: [model],
      providerId: "starai-managed-" + createHash("sha256").update(`${accountId}\0${id}`).digest("hex"),
      baseUrl: `http://127.0.0.1:${41000 + i}/v1`, secretValue: "local-fixture-only-not-a-real-key-" + i }));
}

test("real Host: retired employees cannot displace delegates or override session settings", options, async t => {
  const { host, dataDir } = await isolated(t);
  const dir = join(dataDir, ".agents", "subagents");
  await mkdir(dir, { recursive: true });
  const employee = id => "---\nname: " + id + "\ndescription: Legacy\navatarTone: cyan\npermissionPreset: edit\nmemoryEnabled: false\n---\nOld employee.";
  for (let i = 0; i < 16; i++) {
    await writeFile(join(dir, "staff-" + i + ".md"), employee("staff-" + i));
  }
  await writeFile(join(dir, "custom.md"), "---\nname: custom\ndescription: My own role\nrole: Reader\n---\nReview code.");
  for (const method of ["agents.list", "agents.active"]) {
    const { subagents } = await host.call(method, { projectPath: null });
    assert.deepEqual(subagents.map(role => role.id), ["custom"]);
  }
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
  assert.deepEqual(parent.subagents.map(role => role.name).sort(),
    ["code-reviewer", "custom", "explorer", "fixer", "test-runner", "ui-designer"]);
  assert.equal(parent.provider.id, groups[0].providerId);
  assert.equal(parent.thinkingLevel, "low");
  for (const sessionKind of ["employee", "group"]) {
    await assert.rejects(launch({ ...general, sessionKind }), /read-only/);
  }
  assert.equal(await readFile(join(dir, "staff-0.md"), "utf8"), employee("staff-0"));
});
