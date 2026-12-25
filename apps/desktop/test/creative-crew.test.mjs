import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import test from "node:test";
import * as shared from "@pi-desktop/shared";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { builtinSkills, loadBuiltinSkillBody, assertBuiltinSkillEnabled } = await import("../electron/main/builtin-skills.ts");
const presets = shared.EMPLOYEE_STARTER_PRESETS;
const { planGroupRound } = await import("../electron/main/services/group-router.ts");

test("compact templates use distinct specialists and reserve development for production teams", () => {
  for (const team of shared.STARTER_EMPLOYEE_TEAMS) {
    assert.ok(team.memberPresetIds.length >= 2 && team.memberPresetIds.length <= 4, team.id);
    assert.equal(new Set(team.memberPresetIds).size, team.memberPresetIds.length, team.id);
    assert.ok(team.memberPresetIds.includes(team.leaderPresetId), team.id);
  }
  assert.deepEqual(shared.STARTER_EMPLOYEE_TEAMS.map(t => t.memberPresetIds), [
    ["luoyin-mv", "jianglv-sound", "tangli-pixel", "chenmo-engineer"],
    ["shenyan-director", "xiazhi-writer", "yinxing-video", "chenmo-engineer"],
    ["suhe-pm", "linche-designer", "chenmo-engineer"],
    ["suhe-pm", "chenmo-engineer", "wenxi-copywriter"],
    ["zhouyan-researcher", "luming-architect", "suhe-pm"],
  ]);
});

test("every starter handoff ends with an execution stage for the developer", async () => {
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
const id = "pi-desktop/manju-laoli";

test("creative specialists retain a shared shot vocabulary including optional members", () => {
  assert.equal(new Set(presets.map(p => p.id)).size, 16);
  const creatives = presets.filter(p => p.category === "content" && p.id !== "wenxi-copywriter");
  assert.equal(creatives.length, 10);
  for (const preset of creatives) {
    assert.match(preset.body, /S01/);
    assert.match(preset.body, /交接/);
    assert.match(preset.body, /付费/);
    assert.equal(preset.permissionPreset, "auto");
  }
});

test("portraits resolve on clean installs and preserve explicit overrides", () => {
  const files = new Set();
  for (const p of presets) {
    const record = { ...p, name: p.id, tools: [], enabled: true };
    const profile = shared.employeeProfileFromSubagentRecord(record);
    const image = shared.starterPortrait(p.id);
    assert.equal(profile.avatarImage, image);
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

test("old starter prompts upgrade exactly once without replacing custom text", () => {
  for (const p of presets.slice(0, 6)) {
    const old = p.body.split("\n\n## 交付标准")[0];
    assert.notEqual(old, p.body);
    assert.equal(shared.effectiveStarterBody(p.id, old.replaceAll("\n", "\r\n")), p.body);
    assert.equal(shared.effectiveStarterBody(p.id, p.body), p.body);
    assert.equal(shared.effectiveStarterBody(p.id, old + "!"), old + "!");
    assert.equal(shared.effectiveStarterBody("other", old), old);
  }
});

test("director is default, local, attributed, and can be disabled", async () => {
  const skill = builtinSkills({}).find(item => item.id === id);
  assert.equal(skill?.name, "manju-laoli");
  assert.match(skill.description, /漫剧老李/);
  const { body } = loadBuiltinSkillBody(id);
  assert.match(body, /GenerateVideo/);
  assert.match(body, /S01/);
  assert.match(body, /lixiaoxiao9888-create/);
  assert.doesNotMatch(body, /curl |pip install|npm install|api[_-]?key/i);
  assert.ok(!builtinSkills({ disabledIds: [id] }).some(item => item.id === id));
  await assert.rejects(assertBuiltinSkillEnabled(id, async () => [id]), /disabled/);
});
