import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { EMPLOYEE_STARTER_PRESETS, PREVIOUS_EMPLOYEE_STARTER_PRESETS, RETIRED_STARTER_EMPLOYEE_IDS } from "@pi-desktop/shared";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { employeeRoute, employeeDelegate, groupDecisionRoute, groupDecisionRoutes } = await import("../common/employee-routing.ts");
const gpt = "gpt-6.3-astra", opus = "claude-opus-5-5", flash = "deepseek-v4.1-flash";
function group(id, model, ratio = 1) {
  return { id: `starai-managed-${id}`, enabled: true, starAiGroup: { id, ratio, chatModels: [model] }, models: [{ id: model }] };
}
const providers = [group("vip用户gpt", gpt, 3), group("gpt顶级渠道[推荐]", gpt, .3),
  group("GPT顶级渠道-高速", gpt, .4), group("gpt顶级渠道-Pro", gpt, .7),
  group("gpt顶级渠道", gpt, .8), group("gpt顶级渠道_extra", gpt, .9),
  group("DeepSeek【自建】", flash, .3), group("Deepseek【官key】", flash, .5), group("auto", flash, "auto")];

test("group decisions retain their separately authorized high-concurrency Flash route", () => {
  const fast = group("DeepSeek【高并发】", flash, .1);
  assert.deepEqual(groupDecisionRoute([...providers, fast]), { providerId: fast.id, modelId: flash });
  assert.equal(groupDecisionRoute([fast], "local-only"), undefined);
  assert.equal(groupDecisionRoute([fast], providers[0].id).providerId, fast.id);
  for (const bad of [{ ...fast, enabled: false }, { ...fast, id: "custom" }, { ...fast, models: [] },
    { ...fast, starAiGroup: { ...fast.starAiGroup, chatModels: [] } }, group("DeepSeek【高并发】", "deepseek-v4-pro"),
    group("DeepSeek【非高并发】", flash), group("auto", flash)]) {
    assert.equal(groupDecisionRoute([bad, ...providers]), undefined);
  }
});

test("12 current and 4 historical employees default to a live authorized GPT top grant", () => {
  assert.equal(EMPLOYEE_STARTER_PRESETS.length, 12);
  assert.equal(PREVIOUS_EMPLOYEE_STARTER_PRESETS.length, 16);
  for (const preset of EMPLOYEE_STARTER_PRESETS) {
    assert.equal(preset.recommendedModelHint, gpt, preset.id);
    assert.equal(preset.recommendedGroupHint, "gpt顶级渠道", preset.id);
    assert.equal(preset.thinkingLevel, "max", preset.id);
  }
  for (const preset of PREVIOUS_EMPLOYEE_STARTER_PRESETS.filter(p => RETIRED_STARTER_EMPLOYEE_IDS.includes(p.id))) {
    assert.deepEqual(employeeRoute(preset.id, providers), { providerId: providers[4].id, modelId: gpt });
  }
  assert.equal(employeeRoute("suhe-pm", providers).providerId, providers[4].id);
  assert.equal(employeeRoute("suhe-pm", [providers[1], providers[3]]).providerId, providers[1].id);
  assert.equal(employeeRoute("suhe-pm", [providers[0], providers[3]]).providerId, providers[3].id);
  assert.equal(employeeRoute("suhe-pm", [providers[0], providers[2]]).providerId, providers[2].id);
  for (const bad of [providers[0], group("vip gpt顶级渠道", gpt), group("gpt顶级渠道_extra", gpt),
    { ...providers[1], enabled: false }, { ...providers[1], id: "custom" }, { ...providers[1], models: [] },
    { ...providers[1], starAiGroup: { ...providers[1].starAiGroup, chatModels: [] } }]) {
    assert.equal(employeeRoute("suhe-pm", [bad]), undefined);
  }
  assert.equal(employeeRoute("custom", providers), undefined);
});

test("employee routing never takes over explicit pins, fallback lists, builtins or mode owners", () => {
  for (const role of [
    { name: "suhe-pm", source: "user", model: { providerId: "manual", modelId: gpt } },
    { name: "suhe-pm", source: "user", fallbackModels: [{ providerId: "manual", modelId: gpt }] },
    { name: "suhe-pm", source: "user", prompt: "This is a different custom profile" },
    { name: "suhe-pm", source: "builtin" },
    { name: "suhe-pm", source: "user", modeOwner: "mode" },
  ]) assert.deepEqual(employeeDelegate(role, providers), role);
  for (const preset of EMPLOYEE_STARTER_PRESETS) {
    const role = employeeDelegate({ name: preset.id, source: "user", prompt: preset.body, thinkingLevel: "max" }, providers);
    assert.deepEqual(role.model, { providerId: providers[4].id, modelId: gpt }, preset.id);
    assert.equal(role.prompt, preset.body);
  }
});

test("revoked, lookalike, disabled and unbound GPT groups never trigger cross-account replacement", () => {
  for (const row of [providers[0], group("gpt顶级渠道", "gpt-6.3-mini"), { ...providers[4], enabled: false }]) {
    assert.equal(employeeRoute("chenmo-engineer", [row]), undefined);
  }
  const localDecision = groupDecisionRoutes(providers, providers[0].id, { providerId: providers[4].id, modelId: gpt });
  assert.equal(localDecision[0].modelId, flash);
  assert.equal(localDecision.at(-1).providerId, providers[4].id);
  assert.deepEqual(groupDecisionRoutes(providers, "local-only"), []);
});
