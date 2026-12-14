import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { assertBuiltinSkillEnabled, builtinSkillCatalog, builtinSkills, loadBuiltinSkillBody } =
  await import("../electron/main/builtin-skills.ts");
const { createVideoGenerationTool } = await import("../electron/main/services/video-generation-service.ts");
const id = "pi-desktop/starai-grok-video";
const model = "grok-imagine-video-1.5（按次）";

test("Grok is discoverable and can be disabled independently of general video guidance", async () => {
  for (const catalog of [builtinSkillCatalog(), builtinSkills({}), builtinSkills({ remote: true })]) {
    const entry = catalog.find(skill => skill.id === id);
    assert.equal(entry?.name, "starai-grok-video");
    assert.match(entry.description, /Grok Imagine/i);
  }
  const { body } = loadBuiltinSkillBody(id);
  assert.ok(body.includes(model));
  assert.match(body, /GenerateVideo/);
  const remaining = builtinSkills({ disabledIds: [id] });
  assert.ok(!remaining.some(skill => skill.id === id));
  assert.ok(remaining.some(skill => skill.id === "pi-desktop/videogen"));
  await assert.rejects(assertBuiltinSkillEnabled(id, async () => [id]), /disabled/i);
});

test("invalid Grok inputs stop before accessing local media or the account", async () => {
  const tool = createVideoGenerationTool({
    getHost: () => assert.fail("unexpected host access"),
    getStarAi: () => assert.fail("unexpected account access"),
  });
  for (const invalid of [
    { aspectRatio: "16:9" }, { resolution: "1080p" }, { audio: ["track.wav"] },
    { seconds: 3 }, { images: Array(8).fill("frame.png") },
  ]) {
    const result = await tool({ args: { model, prompt: "Dawn", ...invalid } });
    assert.equal(result.errorCode, "INVALID_ARGUMENT");
  }
});

test("text-only Grok submits one fixed-resolution Studio form and saves the MP4", async t => {
  const dataDir = await mkdtemp(join(tmpdir(), "starai-grok-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const forms = [];
  const bytes = Buffer.from("00000018667479706d703432000000006d70343269736f6d", "hex");
  const tool = createVideoGenerationTool({
    dataDir,
    getHost: () => ({
      call: async method => {
        if (method === "session.getScratchPath") return { path: join(dataDir, "scratch", "s1") };
        if (method === "session.get") return { session: { id: "s1" } };
        assert.fail(method);
      },
    }),
    getStarAi: () => ({
      isSignedIn: async () => true,
      studioMedia: {
        submit: async form => {
          forms.push(form);
          return Response.json({ success: true, data: {
            id: "vid_1", status: "completed", result_urls: ["/pg/studio/generations/vid_1/content?index=0"],
          } });
        },
        download: async () => new Response(bytes, { headers: { "content-type": "video/mp4" } }),
      },
    }),
  });
  const result = await tool({
    sessionId: "s1", toolCallId: "grok", signal: new AbortController().signal,
    args: { prompt: "Dawn", model: "grok-imagine-video-1.5" },
  });
  assert.equal(result.ok, true);
  assert.equal(forms.length, 1);
  const [form] = forms;
  assert.equal(form.get("model"), model);
  assert.equal(form.get("resolution"), "720p");
  assert.equal(form.get("seconds"), "6");
  for (const field of ["aspect_ratio", "image[]", "audio[]"]) assert.equal(form.has(field), false);
  assert.deepEqual(await readFile(result.content.result.path), bytes);
});
