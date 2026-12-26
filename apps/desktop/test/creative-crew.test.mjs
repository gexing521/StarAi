import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import test from "node:test";
import * as shared from "@pi-desktop/shared";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { builtinSkills, loadBuiltinSkillBody, assertBuiltinSkillEnabled } = await import("../electron/main/builtin-skills.ts");
const presets = shared.EMPLOYEE_STARTER_PRESETS;
const { planGroupRound } = await import("../electron/main/services/group-router.ts");

const ids = presets.map(p => p.id);
test("four compact templates use only retained staff and reserve development for production", () => {
  assert.equal(shared.STARTER_EMPLOYEE_TEAMS.length, 4);
  for (const team of shared.STARTER_EMPLOYEE_TEAMS) {
    assert.ok(team.memberPresetIds.length >= 3 && team.memberPresetIds.length <= 4, team.id);
    assert.equal(new Set(team.memberPresetIds).size, team.memberPresetIds.length, team.id);
    assert.ok(team.memberPresetIds.includes(team.leaderPresetId), team.id);
    assert.ok(team.memberPresetIds.every(id => ids.includes(id)), team.id);
  }
  assert.deepEqual(shared.STARTER_EMPLOYEE_TEAMS.map(t => t.memberPresetIds), [
    ["shenyan-director", "jianglv-sound", "moran-art", "chenmo-engineer"],
    ["shenyan-director", "xiazhi-writer", "yinxing-video", "chenmo-engineer"],
    ["suhe-pm", "linche-designer", "chenmo-engineer"],
    ["zhouyan-researcher", "luming-architect", "suhe-pm"],
  ]);
});

test("every production handoff ends with engineering", async () => {
  for (const team of shared.STARTER_EMPLOYEE_TEAMS.filter(t => t.mode === "handoff")) {
    const config = shared.normalizeGroupChatConfig({ mode: team.mode, memberIds: team.memberPresetIds, leaderId: team.leaderPresetId });
    const members = config.memberIds.map(id => shared.findEmployeeStarterPreset(id));
    const spoken = [];
    for (let round = 1; round <= members.length; round++) {
      const plan = await planGroupRound({ config, members, round, maxRounds: members.length,
        userText: "请按顺序准备制作单", recentTranscript: "", alreadySpokenIds: spoken });
      if (round === members.length) assert.equal(plan.brief, false);
      assert.equal(plan.doneAfterRound, round === members.length);
      spoken.push(...plan.speakers.map(s => s.id));
    }
    assert.deepEqual(spoken, team.memberPresetIds);
    assert.equal(spoken.at(-1), "chenmo-engineer");
  }
});

test("six creative starters retain a shared shot vocabulary and paid-generation boundary", () => {
  assert.equal(ids.length, 12);
  const creatives = presets.filter(p => ["shenyan-director", "xiazhi-writer", "moran-art", "jianglv-sound", "yinxing-video", "luzhou-editor"].includes(p.id));
  assert.equal(creatives.length, 6);
  for (const preset of creatives) {
    assert.match(preset.body, /S01/);
    assert.match(preset.body, /交接/);
    assert.match(preset.body, /付费/);
    assert.equal(preset.permissionPreset, "auto");
    assert.equal(preset.recommendedModelHint, "gpt-6.3-astra");
  }
});

test("all sixteen current and historical offline portraits and explicit overrides remain available", () => {
  const files = new Set();
  for (const preset of shared.PREVIOUS_EMPLOYEE_STARTER_PRESETS) {
    const record = { ...preset, name: preset.id, tools: [], enabled: true };
    const image = shared.starterPortrait(preset.id);
    assert.equal(shared.employeeProfileFromSubagentRecord(record).avatarImage, image);
    assert.ok(shared.isBundledStarterPortrait(image));
    assert.ok(shared.isSafeEmployeeAvatarFilename(image));
    assert.equal(shared.employeeProfileFromSubagentRecord({ ...record, avatarImage: "custom.png" }).avatarImage, "custom.png");
    const bytes = readFileSync(new URL(`../resources/employee-portraits/${image}`, import.meta.url));
    assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
    files.add(bytes.toString("hex"));
  }
  assert.equal(files.size, 16);
  assert.equal(shared.starterPortrait("../suhe-pm"), undefined);
  assert.equal(shared.starterPortrait("custom"), undefined);
});

test("previous canonical prompts migrate in memory while edited and retired prompts are preserved", () => {
  for (const previous of shared.PREVIOUS_EMPLOYEE_STARTER_PRESETS.slice(0, 6)) {
    const next = presets.find(row => row.id === previous.id);
    assert.ok(next);
    const original = previous.body.split("\n\n## 交付标准")[0];
    assert.equal(shared.effectiveStarterBody(previous.id, previous.body), next.body);
    assert.equal(shared.effectiveStarterBody(previous.id, original.replaceAll("\n", "\r\n")), next.body);
    assert.equal(shared.effectiveStarterBody(previous.id, previous.body + "!"), previous.body + "!");
  }
  for (const id of shared.RETIRED_STARTER_EMPLOYEE_IDS) {
    const old = shared.findEmployeeStarterPreset(id).body;
    assert.equal(shared.effectiveStarterBody(id, old), old);
  }
});

test("director skill remains attributed, local, and disableable", async () => {
  const skill = builtinSkills({}).find(item => item.id === "pi-desktop/manju-laoli");
  assert.equal(skill?.name, "manju-laoli");
  assert.match(skill.description, /漫剧老李/);
  const { body } = loadBuiltinSkillBody("pi-desktop/manju-laoli");
  assert.match(body, /GenerateVideo/);
  assert.match(body, /S01/);
  assert.match(body, /lixiaoxiao9888-create/);
  assert.doesNotMatch(body, /curl |pip install|npm install|api[_-]?key/i);
  assert.ok(!builtinSkills({ disabledIds: ["pi-desktop/manju-laoli"] }).some(item => item.id === "pi-desktop/manju-laoli"));
  await assert.rejects(assertBuiltinSkillEnabled("pi-desktop/manju-laoli", async () => ["pi-desktop/manju-laoli"]), /disabled/);
});
