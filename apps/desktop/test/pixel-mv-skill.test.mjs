import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { register } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { builtinSkillCatalog, builtinSkills, loadBuiltinSkillBody } =
  await import("../electron/main/builtin-skills.ts");

test("the bundled pixel MV skill exposes its rendering resources in local sessions", () => {
  const id = "pi-desktop/pixel-mv";
  assert.equal(builtinSkillCatalog().find((skill) => skill.id === id)?.name, "像素风MV制作");
  assert.ok(builtinSkills({}).some((skill) => skill.id === id));
  assert.ok(!builtinSkills({ remote: true }).some((skill) => skill.id === id));
  assert.ok(!builtinSkills({ disabledIds: [id] }).some((skill) => skill.id === id));
  const { location, body } = loadBuiltinSkillBody(id);
  for (const path of [
    "engine/lib.py", "engine/render.py", "tools/env_check.py", "tools/analyze_audio.py",
    "tools/build.py", "tools/qc.py", "tools/cover.py",
    "templates/project/scenes.py", "examples/youjing/scenes.py",
  ]) {
    assert.ok(statSync(join(dirname(location), path)).isFile(), path);
  }
  assert.ok(body.includes("engine/render.py"));
});
