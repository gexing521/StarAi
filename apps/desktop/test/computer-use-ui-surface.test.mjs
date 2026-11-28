import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("ComputerUseIndicator mounts above the composer input rather than inside ComposerToolbar", async () => {
  const [composerSource, toolbarSource, indicatorSource, indicatorCss] = await Promise.all([
    readFile(new URL("../src/components/Composer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/features/chat/composer/ComposerToolbar.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/features/computer-use/ComputerUseIndicator.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/styles/computer-use.css", import.meta.url), "utf8"),
  ]);

  assert.match(composerSource, /<ComputerUseIndicator\b/);
  assert.ok(
    composerSource.indexOf("<ComputerUseIndicator") < composerSource.indexOf("composer-shell"),
    "ComputerUseIndicator renders in .composer-stack above .composer-shell",
  );
  assert.ok(!toolbarSource.includes("ComputerUseIndicator"), "ComposerToolbar must not render ComputerUseIndicator");

  assert.ok(indicatorSource.includes('t("computerUse.operating")'));
  assert.ok(indicatorSource.includes('t("computerUse.stop")'));
  assert.ok(!indicatorSource.includes("computerUse.stepsLeft"), "indicator must not show step budget clutter");
  assert.ok(!indicatorSource.includes("computerUse.captureA11yOnly"), "indicator must not show capture badge clutter");
  assert.ok(!indicatorSource.includes("computerUse.captureWithPixels"), "indicator must not show capture badge clutter");
  assert.match(indicatorCss, /\.computer-use-indicator-stop[\s\S]*white-space:\s*nowrap/);
});

test("ComputerCursor omits the raw element UID floating label and uses the redesigned pointer", async () => {
  const [cursorSource, cursorCss] = await Promise.all([
    readFile(new URL("../src/features/computer-use/ComputerCursor.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/styles/computer-cursor.css", import.meta.url), "utf8"),
  ]);

  assert.ok(!cursorSource.includes("computer-cursor-label"), "cursor must not render raw UID label pill");
  assert.ok(!cursorCss.includes("computer-cursor-label"), "cursor CSS must not keep dead label pill rule");
  assert.match(cursorSource, /computer-cursor-backdrop/);
  assert.match(cursorSource, /computer-cursor-svg/);
  assert.match(cursorSource, /is-pressing/);
  assert.match(cursorCss, /backdrop-filter:\s*blur\(/);
});
