import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("light and dark brand marks are distinct 192x192 PNG assets", async () => {
  const [light, dark] = await Promise.all([
    readFile(new URL("../src/assets/brand/logo-light.png", import.meta.url)),
    readFile(new URL("../src/assets/brand/logo-dark.png", import.meta.url)),
  ]);
  for (const [label, buf] of [
    ["logo-light.png", light],
    ["logo-dark.png", dark],
  ]) {
    assert.deepEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], label);
    assert.equal(buf.readUInt32BE(16), 192, `${label} width`);
    assert.equal(buf.readUInt32BE(20), 192, `${label} height`);
  }
  assert.notDeepEqual(light, dark, "dark brand mark must not duplicate the light card");
});

test("StarAI bespoke icon library defines core shell, AI, and native caption glyphs", async () => {
  const [starIcons, icons, controls] = await Promise.all([
    read("../src/components/star-icons.tsx"),
    read("../src/components/icons.tsx"),
    read("../src/components/WindowControls.tsx"),
  ]);

  for (const symbol of [
    "StarWindowMinimize",
    "StarWindowMaximize",
    "StarWindowRestore",
    "StarWindowClose",
    "StarNewSession",
    "StarSidebar",
    "StarPanel",
    "StarPanelOpen",
    "StarPlug",
    "StarSettings",
    "StarSparkles",
    "StarBot",
    "StarShield",
    "StarMark",
    "StarStop",
  ]) {
    assert.match(starIcons, new RegExp(`export function ${symbol}\\(`));
  }

  // Font-scale sizing helper stays shared across bespoke and Lucide icons.
  assert.match(starIcons, /export function withScaledIconStyle\(/);
  assert.match(starIcons, /style=\{withScaledIconStyle\(size, style\)\}/);
  // Explicit fill props (such as pinned stars/pins) are honored cleanly.
  assert.match(starIcons, /fill=\{solid \? fill : ROSE\}/);

  // Brand soft-color duotone accents resolve through theme-adaptive tokens in
  // both dark and light themes.
  const tokensCss = await read("../src/styles/tokens.css");
  const lightStart = tokensCss.indexOf(':root[data-theme="light"] {');
  const themeStart = tokensCss.indexOf("@theme {");
  const darkBlock = tokensCss.slice(0, lightStart);
  const lightBlock = tokensCss.slice(lightStart, themeStart);
  for (const tone of ["cyan", "indigo", "violet", "rose", "amber", "emerald", "teal"]) {
    assert.match(darkBlock, new RegExp(`--ds-icon-${tone}:`), `dark defines --ds-icon-${tone}`);
    assert.match(lightBlock, new RegExp(`--ds-icon-${tone}:`), `light defines --ds-icon-${tone}`);
    assert.match(starIcons, new RegExp(`var\\(--ds-icon-${tone},`), `star-icons uses --ds-icon-${tone}`);
  }

  for (const exported of [
    "IconWindowMinimize",
    "IconWindowMaximize",
    "IconWindowRestore",
    "IconWindowClose",
    "IconNewSession",
    "IconSidebar",
    "IconPanel",
    "IconPanelOpen",
    "IconSettings",
    "IconPlug",
    "IconSparkles",
    "IconBot",
    "IconTarget",
    "IconShield",
    "IconListChecks",
    "IconWorkflow",
    "IconStar",
    "IconStop",
    "IconInfo",
    "IconImage",
    "IconKey",
    "IconLink",
    "IconWrench",
    "IconPullRequest",
  ]) {
    assert.match(icons, new RegExp(`export const ${exported}\\s*=`));
  }

  // New-session affordance uses a speech-bubble + plus glyph rather than an edit stylus.
  const newSessionFn = starIcons.match(/export function StarNewSession[\s\S]*?\n\}/)?.[0] ?? "";
  assert.match(newSessionFn, /stroke=\{INDIGO\} strokeWidth="1\.85"/);
  assert.match(newSessionFn, /M12 7\.7v6\.1M8\.95 10\.75h6\.1/);
  assert.doesNotMatch(newSessionFn, /compose stylus|6\.26-6\.54/);

  // Windows/Linux caption controls use dedicated restore/maximize glyphs rather
  // than generic document-copy or square utility icons.
  assert.match(controls, /IconWindowMinimize/);
  assert.match(controls, /IconWindowMaximize/);
  assert.match(controls, /IconWindowRestore/);
  assert.match(controls, /IconWindowClose/);
  assert.doesNotMatch(controls, /IconCopy|IconSquare/);
  assert.match(controls, /root\.dataset\.winMaximized\s*=/);
  assert.match(controls, /root\.dataset\.winFocused\s*=/);
  assert.doesNotMatch(controls, /windowMaximized/);
});
