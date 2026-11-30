import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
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

test("audio analysis reports cue timings without repeating lyrics from the file or audio tags", (t) => {
  const python = process.platform === "win32" ? "python" : "python3";
  for (const [command, args] of [
    [python, ["-c", "import numpy"]],
    ["ffmpeg", ["-version"]],
    ["ffprobe", ["-version"]],
  ]) {
    if (spawnSync(command, args).status !== 0) {
      return t.skip(`Pixel MV analysis requires ${command} and NumPy`);
    }
  }

  const root = mkdtempSync(join(tmpdir(), "pixel-mv-analysis-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const audio = join(root, "song.flac");
  const lrc = join(root, "song.lrc");
  execFileSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "sine=duration=2",
    "-metadata", "title=Test Song", "-metadata", "lyrics=Embedded lyric mentioning artist",
    audio,
  ]);
  writeFileSync(lrc, "[00:01.50]Last lyric line\n[00:00.25][00:01.00]Repeated lyric line\n");

  const { location } = loadBuiltinSkillBody("pi-desktop/pixel-mv");
  const output = execFileSync(python, [
    join(dirname(location), "tools", "analyze_audio.py"), audio, lrc,
  ], { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
  assert.match(output, /Test Song/);
  assert.match(output, /DURATION 2\.00s/);
  assert.match(output, /0\.25\s+gap->\s*0\.75s\s+1\.00\s+gap->\s*0\.50s\s+1\.50\s+gap->\s*0\.50s/);
  assert.doesNotMatch(output, /Last lyric line|Repeated lyric line|Embedded lyric mentioning artist/);
});
