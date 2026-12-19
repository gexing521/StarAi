import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { EMPLOYEE_STARTER_PRESETS } from "@pi-desktop/shared";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { employeeRoute, employeeDelegate, groupDecisionRoute, groupDecisionRoutes } = await import("../common/employee-routing.ts");
const gpt = "gpt-6.3-astra", opus = "claude-opus-5-5", neon = "gemini-4-neon", flash = "deepseek-v4.1-flash";
const m4 = "minimax-m4";
function group(id, model, ratio = 1) {
  return { id: `starai-managed-${id}`, enabled: true, starAiGroup: { id, ratio, chatModels: [model] }, models: [{ id: model }] };
}
const providers = [group("vip用户gpt", gpt, 3), group("gpt顶级渠道[推荐]", gpt, .3),
  group("claude-ccmax[0注入现签]", opus, 1.3), group("minimax特价", m4, .1),
  group("Gemini分组-自建-高缓", neon), group("Gemini稳定分组-高缓", neon, 1.4),
  group("DeepSeek【自建】", flash, .3), group("Deepseek【官key】", flash, .5), group("auto", flash, "auto")];

test("group decisions prefer only the live high-concurrency Flash grant, independent of employee pricing", () => {
  const fast = group("DeepSeek【高并发】", flash, .1);
  assert.deepEqual(groupDecisionRoute([...providers, fast]), { providerId: fast.id, modelId: flash });
  assert.equal(groupDecisionRoute([fast], "local-only"), undefined);
  assert.equal(groupDecisionRoute([fast], providers[0].id).providerId, fast.id);
  assert.equal(employeeRoute("zhouyan-researcher", [fast, ...providers]).providerId, providers[7].id);
  for (const bad of [{ ...fast, enabled: false }, { ...fast, id: "custom" }, { ...fast, models: [] },
    { ...fast, starAiGroup: { ...fast.starAiGroup, chatModels: [] } }, group("DeepSeek【高并发】", "deepseek-v4-pro"),
    group("DeepSeek【非高并发】", flash), group("auto", flash)]) {
    assert.equal(groupDecisionRoute([bad, ...providers]), undefined);
  }
});

test("all 16 starters request max; only the seven former Opus roles move to discount M4", () => {
  const selected = new Map([[gpt, 1], [m4, 3], [neon, 5], [flash, 7]]);
  assert.equal(EMPLOYEE_STARTER_PRESETS.length, 16);
  assert.deepEqual(EMPLOYEE_STARTER_PRESETS.filter(p => p.recommendedModelHint === m4).map(p => p.id).sort(),
    ["guchuan-board", "linche-designer", "luoyin-mv", "moran-art", "shenyan-director", "suhe-pm", "tangli-pixel"]);
  for (const preset of EMPLOYEE_STARTER_PRESETS) {
    assert.equal(preset.thinkingLevel, "max");
    const route = employeeRoute(preset.id, providers.toReversed());
    assert.equal(route.providerId, providers[selected.get(preset.recommendedModelHint)].id);
    assert.equal(route.modelId, preset.recommendedModelHint);
  }
  for (const [name, expected] of [["chenmo-engineer", gpt], ["linche-designer", m4], ["wenxi-copywriter", neon], ["zhouyan-researcher", flash]]) {
    assert.equal(employeeRoute(name, providers).modelId, expected);
    const role = employeeDelegate({ name, source: "user", thinkingLevel: "max" }, providers);
    assert.equal(employeeDelegate({ name, source: "user" }, providers).thinkingLevel, undefined);
    assert.equal(role.model.modelId, expected);
    assert.equal(role.thinkingLevel, "max");
  }
});

test("M4 employees require the live discount grant even when higher-priced routes exist", () => {
  const name = "linche-designer";
  const target = providers[3];
  const alternatives = [providers[2], group("minimax官key", "MiniMax-M4", 2), group("minimax官key", m4, 2),
    group("minimax非特价", m4, 5), group("auto", m4, 4), group("minimax特价", "minimax-m3")];
  assert.deepEqual(employeeRoute(name, [...alternatives, target]), { providerId: target.id, modelId: m4 });
  assert.equal(employeeRoute(name, alternatives), undefined);
  for (const unavailable of [{ ...target, enabled: false }, { ...target, id: "custom" }, { ...target, models: [] },
    { ...target, starAiGroup: { ...target.starAiGroup, chatModels: [] } }]) {
    assert.equal(employeeRoute(name, [unavailable, ...alternatives]), undefined);
  }
  const pinned = { name, source: "user", model: { providerId: providers[2].id, modelId: opus }, thinkingLevel: "low" };
  assert.deepEqual(employeeDelegate(pinned, providers), pinned);
});

test("eligible account routes only; domestic ranking uses the effective price of that model", () => {
  const target = providers[1];
  for (const row of [{ ...target, enabled: false }, { ...target, id: "custom" }, { ...target, models: [] },
    { ...target, starAiGroup: { ...target.starAiGroup, chatModels: [] } }, providers[0]]) {
    assert.equal(employeeRoute("chenmo-engineer", [row]), undefined);
  }
  const premium = group("DeepSeek【高并发】", flash, .9);
  assert.equal(employeeRoute("zhouyan-researcher", [...providers, premium]).providerId, premium.id);
  assert.equal(employeeRoute("custom", providers), undefined);
  for (const role of [{ source: "builtin" }, { source: "user", model: { providerId: "mine", modelId: "mine" } }, { source: "user", modeOwner: "mode" }]) {
    const item = { name: "chenmo-engineer", ...role, thinkingLevel: "low" };
    assert.deepEqual(employeeDelegate(item, providers), item);
  }
});

test("groupDecisionRoutes falls back to alternate Flash and leader routes when primary group is absent", () => {
  const routes = groupDecisionRoutes(providers, providers[0].id, { providerId: providers[1].id, modelId: gpt });
  assert.equal(routes[0].modelId, flash);
  assert.equal(routes.at(-1).providerId, providers[1].id);
  assert.deepEqual(groupDecisionRoutes(providers, "local-only"), []);
});
