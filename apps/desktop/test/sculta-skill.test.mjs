import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { assertBuiltinSkillEnabled, builtinSkills, loadBuiltinSkillBody } =
  await import("../electron/main/builtin-skills.ts");
const id = "pi-desktop/sculta";

test("ordinary sessions advertise the 3D modeling default and the user override before loading", () => {
  const skill = builtinSkills({}).find(entry => entry.id === id);
  assert.equal(skill?.name, "sculta");
  assert.match(skill.description, /3D modeling/i);
  assert.match(skill.description, /Sculta by default unless the user specifies/i);
  const { body } = loadBuiltinSkillBody(id);
  assert.match(body, /use the software the user specifies/i);
  assert.match(body, /do not silently switch/i);
  assert.match(body, /sculta --help/);
});

test("missing Sculta requires approval, installation and verification before modeling", () => {
  const { body } = loadBuiltinSkillBody(id);
  assert.match(body, /neither.*available.*install Sculta first/i);
  const steps = ["user approval", "npm install", "sculta-3d", "sculta spec", "sculta eval"];
  let previous = -1;
  for (const step of steps) {
    const position = body.indexOf(step, previous + 1);
    assert.ok(position > previous, `Missing or out of order: ${step}`);
    previous = position;
  }
});

test("disabling the modeling skill removes its catalog entry and blocks stale loads", async () => {
  const disabledIds = [id];
  assert.equal(builtinSkills({ disabledIds }).some(entry => entry.id === id), false);
  await assert.rejects(assertBuiltinSkillEnabled(id, async () => disabledIds), /disabled/i);
  await assertBuiltinSkillEnabled(id, async () => []);
});
