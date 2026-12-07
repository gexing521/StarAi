import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { loadStyles } from "./helpers/styles.mjs";

const [globalsCss, tokensCss, winShellCss, effectiveStyles] = await Promise.all([
  readFile(new URL("../src/styles/globals.css", import.meta.url), "utf8"),
  readFile(new URL("../src/styles/tokens.css", import.meta.url), "utf8"),
  readFile(new URL("../src/styles/windows-shell.css", import.meta.url), "utf8"),
  loadStyles(),
]);

test("windows-shell.css is imported before responsive.css in globals.css", () => {
  const winIdx = globalsCss.indexOf('@import "./windows-shell.css";');
  const respIdx = globalsCss.indexOf('@import "./responsive.css";');
  assert.ok(winIdx >= 0, "windows-shell.css import present");
  assert.ok(respIdx > winIdx, "responsive.css stays last after windows-shell.css");
});

test("both dark and light token blocks define Windows shell surface tokens", () => {
  const lightStart = tokensCss.indexOf(':root[data-theme="light"] {');
  const themeStart = tokensCss.indexOf("@theme {");
  const darkBlock = tokensCss.slice(0, lightStart);
  const lightBlock = tokensCss.slice(lightStart, themeStart);

  for (const token of [
    "--ds-win-shell-bg",
    "--ds-win-shell-sheen",
    "--ds-win-pane-border",
    "--ds-win-pane-highlight",
    "--ds-win-pane-shadow",
    "--ds-win-frame-border",
    "--ds-win-frame-highlight",
    "--ds-win-frame-border-blur",
    "--ds-win-active-pill-shadow",
    "--ds-win-control-close-hover-bg",
    "--ds-win-control-close-hover-fg",
  ]) {
    assert.match(darkBlock, new RegExp(`${token}:`), `dark block defines ${token}`);
    assert.match(lightBlock, new RegExp(`${token}:`), `light block defines ${token}`);
  }
  assert.match(darkBlock, /--motion-ease-fluid:/);
  assert.match(darkBlock, /--motion-ease-spring:/);
});

test("Windows shell frames rounded floating workspace panes and restores flush maximized chrome", () => {
  // Scenic plugin themes retain their own outer canvas background.
  assert.match(
    winShellCss,
    /:root\[data-platform="win32"\]:not\(\[data-plugin-theme\]\) \.app-shell\s*\{[^}]*background-color:\s*var\(--ds-win-shell-bg\)/s,
  );
  // Subtle ambient inner window frame rim recedes on maximize.
  assert.match(
    winShellCss,
    /:root\[data-platform="win32"\] \.app-shell::after\s*\{[^}]*pointer-events:\s*none;[^}]*border-radius:\s*var\(--ds-win-frame-radius\)/s,
  );
  assert.match(
    winShellCss,
    /:root\[data-platform="win32"\]\[data-win-maximized="true"\]\s*\{[^}]*--ds-win-shell-inset:\s*0px;/s,
  );
  // Floating rounded cards for main workspace and work panel.
  assert.match(
    winShellCss,
    /:root\[data-platform="win32"\] \.main-pane\s*\{[^}]*border-radius:\s*var\(--ds-win-pane-radius\);[^}]*overflow:\s*clip;/s,
  );
  assert.match(
    winShellCss,
    /:root\[data-platform="win32"\] \.work-panel\s*\{[^}]*height:\s*calc\(100% - var\(--ds-win-shell-inset\) \* 2\);[^}]*border-radius:\s*var\(--ds-win-pane-radius\);/s,
  );
  // Maximized window snaps controls back to top-right edge for Fitts's law.
  assert.match(
    winShellCss,
    /:root\[data-platform="win32"\]\[data-win-maximized="true"\] \.window-controls,[\s\S]*?top:\s*0;[\s\S]*?right:\s*0;[\s\S]*?border-radius:\s*0;/,
  );
  // Caption buttons paint floating rounded capsules via ::before while keeping
  // full hit target bounds and reduced-motion opt-out.
  assert.match(
    winShellCss,
    /:root\[data-platform="win32"\] \.window-control-btn::before\s*\{[^}]*border-radius:\s*var\(--radius-xs\);[^}]*pointer-events:\s*none;/s,
  );
  assert.match(
    effectiveStyles,
    /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?:root\[data-platform="win32"\] \.app-shell::after/,
  );
});
