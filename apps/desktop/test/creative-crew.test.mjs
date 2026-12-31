import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { builtinSkills, loadBuiltinSkillBody, assertBuiltinSkillEnabled, canvasDirectorContext } = await import("../electron/main/builtin-skills.ts");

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

test("canvas preloads only the bundled director's creative guidance", () => {
  assert.equal(canvasDirectorContext(), undefined);
  assert.equal(canvasDirectorContext([{ id: "other/manju-laoli", name: "manju-laoli" }]), undefined);
  const context = canvasDirectorContext(builtinSkills({}));
  assert.match(context, /pi-desktop\/manju-laoli/);
  assert.match(context, /S01/);
  assert.match(context, /canvas_list_models/);
  assert.match(context, /canvas_create_generation_flow/);
  assert.doesNotMatch(context, /GenerateVideo|GenerateImages|MIT License|standalone-generation/);
});
