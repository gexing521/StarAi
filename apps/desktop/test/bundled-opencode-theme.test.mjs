import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULT_THEME_PREFERENCE } from "@pi-desktop/shared";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));

const id = "pi.theme.opencode";
const pluginDir = fileURLToPath(new URL(`../resources/plugins/${id}/`, import.meta.url));
const hostEntry = fileURLToPath(new URL("../electron/main/plugin-host-process.mjs", import.meta.url));

function spawnProcess({ entry }) {
  const child = fork(entry, [], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  return {
    postMessage: (message) => { if (child.connected) child.send(message); },
    onMessage: (handler) => child.on("message", handler),
    onExit: (handler) => child.on("exit", (code) => handler(code ?? 0)),
    kill: () => child.kill(),
  };
}

test("bundled OpenCode theme plugin loads and registers dark and light themes", { timeout: 20_000 }, async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-opencode-theme-"));
  const previousData = process.env.PI_DESKTOP_DATA_DIR;
  process.env.PI_DESKTOP_DATA_DIR = dataDir;
  const { PluginRuntime } = await import("../electron/main/plugin-runtime.ts");
  const manifest = JSON.parse(await readFile(join(pluginDir, "manifest.json"), "utf8"));
  const runtime = new PluginRuntime({
    hostEntry,
    spawnProcess,
    isPluginActiveInProject: (pluginId) => pluginId === id,
  });
  t.after(async () => {
    try { await runtime.unload(id); }
    finally {
      if (previousData === undefined) delete process.env.PI_DESKTOP_DATA_DIR;
      else process.env.PI_DESKTOP_DATA_DIR = previousData;
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  await runtime.loadFromPath(pluginDir, manifest.permissions);
  const themes = runtime.getThemes().filter((entry) => entry.pluginId === id);
  assert.deepEqual(
    themes.map((entry) => [entry.id, entry.base, entry.label]),
    [
      ["plugin:pi.theme.opencode:opencode-dark", "dark", "OpenCode Dark (官方原版)"],
      ["plugin:pi.theme.opencode:opencode-light", "light", "OpenCode Light (官方原版)"],
    ],
  );
  assert.equal(DEFAULT_THEME_PREFERENCE, "plugin:pi.theme.opencode:opencode-light");
  assert.ok(themes.some((entry) => entry.id === DEFAULT_THEME_PREFERENCE && entry.base === "light"));
  for (const theme of themes) {
    assert.ok(theme.css.length > 1000, `expected sanitized CSS for ${theme.id}`);
  }
});
