import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EMPLOYEE_STARTER_PRESETS as presets } from "@pi-desktop/shared";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { createRuntimeLifecycle } = await import("../electron/main/runtime/lifecycle.ts");

async function fixture(t) {
  const dataDir = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "employee-boot-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const staff = new Map(), failed = new Set(), attempts = [], warnings = [];
  const host = { async call(method, params) {
    if (method === "settings.get") return { language: "en" };
    if (method === "agents.list") return { subagents: [...staff.values()] };
    if (method === "agents.create") {
      const profile = params.subagent;
      attempts.push(profile.id);
      if (staff.has(profile.id) || failed.has(profile.id)) throw Error("not writable");
      staff.set(profile.id, profile);
      return { subagent: profile };
    }
    if (method === "plugins.list") return { plugins: [] };
    return {};
  } };
  const noop = async () => {};
  const boot = () => createRuntimeLifecycle({
    dataDir, runtimeState: { host }, getDisplayLocale: () => "zh-CN", isQuitting: () => false,
    logger: { app: (_, level, msg) => { if (level === "warn") warnings.push(msg); } },
    startHost: noop, startSidecar: noop, applyNetworkProxyFromAppSettings: noop,
    plugins: { setServices: noop }, setCurrentWorkspacePath: noop, rememberPluginScopes: noop,
    sendToRenderer: noop, refreshUserMcp: noop, drainApprovedPlanExecutions: noop,
  }).bootBackends();
  return { boot, staff, failed, attempts, warnings };
}

test("first desktop boot populates the complete roster before opening Employees; restart respects deletion", async t => {
  const { boot, staff, attempts } = await fixture(t);
  await boot();
  assert.equal(staff.size, 16);
  for (const p of presets) {
    const employee = staff.get(p.id);
    assert.equal(employee.displayName, p.displayNameEn);
    assert.equal(employee.body, p.body);
    assert.equal(employee.avatarImage, `starai-v1-${p.id}.webp`);
  }
  staff.delete(presets[0].id);
  await boot();
  assert.equal(staff.size, 15);
  assert.equal(attempts.length, 16);
});

test("upgrade leaves edited and disabled profiles untouched, retries only incomplete presets", async t => {
  const { boot, staff, attempts, failed, warnings } = await fixture(t);
  const personal = { id: presets[0].id, body: "mine", enabled: false, avatarImage: "mine.png" };
  staff.set(personal.id, personal);
  staff.set("private", { id: "private" });
  failed.add(presets[1].id);
  await boot();
  assert.equal(staff.size, 16);
  assert.ok(warnings.length);
  assert.ok(!attempts.includes(personal.id));
  staff.delete(presets[2].id);
  attempts.length = 0;
  failed.clear();
  await boot();
  assert.deepEqual(attempts, [presets[1].id]);
  assert.equal(staff.get(personal.id), personal);
  assert.ok(staff.has("private"));
});
