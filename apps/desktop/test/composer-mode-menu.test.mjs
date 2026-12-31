import assert from "node:assert/strict";
import test from "node:test";
import { composerToolbar } from "./helpers/composer-toolbar.mjs";
import { readComposerModule } from "./helpers/source-contracts.mjs";
import { slotSsr } from "./helpers/slot-ssr.mjs";

const modePicker = await readComposerModule("ComposerModePicker.tsx");

test("StarAI chat omits mode and permission selectors before and during a turn", async (t) => {
  const ssr = await slotSsr(t);
  for (const runActive of [false, true]) {
    const render = await composerToolbar(t, ssr, { runActive });
    const html = render();
    assert.doesNotMatch(html, /\bcomposer-(?:mode|permission)\b/);
    assert.match(html, /aria-label="chat\.addFiles"/);
    assert.match(html, /composer-model-thinking-chip/);
    assert.match(html, runActive ? /aria-label="chat\.stopGenerating"/ : /aria-label="chat\.send"/);
  }
});

test("the standalone mode picker lists every mode with the committed one checked", () => {
  assert.match(modePicker, /\{MODE_CYCLE\.map\(\(candidate\) => \(/);
  assert.match(modePicker, /role="menuitemradio"/);
  assert.match(modePicker, /aria-checked=\{mode === candidate\}/);
  assert.match(modePicker, /composer-mode-menu/);
});

test("the standalone picker closes before notifying its owner", () => {
  assert.match(
    modePicker,
    /onClick=\{async \(\) => \{\s*\n\s*setOpen\(false\);\s*\n\s*await onSelect\(candidate\);/,
  );
});
