import assert from "node:assert/strict";
import test from "node:test";
import { readComposerModule } from "./helpers/source-contracts.mjs";

const permissionControlSource = await readComposerModule("ComposerPermissionPicker.tsx");

test("the shared permission picker presents only effective selectable modes", () => {
  assert.match(permissionControlSource, /\["ask", "accept-edits", "auto"\] as const/);
  assert.match(permissionControlSource, /aria-checked=\{composerPermissionMode === candidate\}/);
  assert.match(permissionControlSource, /\{t\(PERMISSION_MODE_I18N_KEYS\[candidate\]\)\}/);
  assert.doesNotMatch(permissionControlSource, /permissionInherit/);
  assert.doesNotMatch(permissionControlSource, /\["inherit",/);
});

test("the shared permission picker cannot open for Goal", () => {
  assert.match(permissionControlSource, /mode === "goal" \? undefined : "menu"/);
  assert.match(permissionControlSource, /disabled=\{controlsBlocked \|\| mode === "goal"\}/);
  assert.match(permissionControlSource, /permissionOpen && mode !== "goal"/);
});
