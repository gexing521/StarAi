import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { builtinSkillCatalog, builtinSkills, loadBuiltinSkillBody } =
  await import("../electron/main/builtin-skills.ts");

test("the removed pixel MV skill is absent from catalogs, on-demand loading and packaged resources", () => {
  const id = "pi-desktop/pixel-mv";
  for (const skills of [builtinSkillCatalog(), builtinSkills({}), builtinSkills({ remote: true })]) {
    assert.ok(!skills.some((skill) => skill.id === id));
  }
  assert.equal(loadBuiltinSkillBody(id), null);
  assert.equal(existsSync(new URL("../resources/skills/pixel-mv/", import.meta.url)), false);
});
