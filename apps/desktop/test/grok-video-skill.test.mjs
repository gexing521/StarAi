import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
    { aspectRatio: "IGNORE" }, { aspectRatio: "4:3" }, { resolution: "1080p" }, { audio: ["track.wav"] },
    { seconds: 3 }, { images: Array(8).fill("frame.png") },
  ]) {
    const result = await tool({ args: { model, prompt: "Dawn", ...invalid } });
    assert.equal(result.errorCode, "INVALID_ARGUMENT");
  }
});

async function setup(t, rejection) {
  const dataDir = await mkdtemp(join(tmpdir(), "starai-grok-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const forms = [];
  const bytes = Buffer.from("00000018667479706d703432000000006d70343269736f6d", "hex");
  const tool = createVideoGenerationTool({
    dataDir,
    getHost: () => ({
      call: async method => {
        if (method === "session.getScratchPath") return { path: join(dataDir, "scratch", "s1") };
        if (method === "session.get") return { session: { id: "s1", projectPath: dataDir } };
        assert.fail(method);
      },
    }),
    getStarAi: () => ({
      isSignedIn: async () => true,
      studioMedia: {
        submit: async form => {
          forms.push(form);
          if (rejection) return Response.json({ success: false, message: rejection }, { status: 400 });
          return Response.json({ success: true, data: {
            id: "vid_1", status: "completed", result_urls: ["/pg/studio/generations/vid_1/content?index=0"],
          } });
        },
        download: async () => new Response(bytes, { headers: { "content-type": "video/mp4" } }),
      },
    }),
  });
  const run = args => tool({ sessionId: "s1", toolCallId: "grok", signal: new AbortController().signal, args });
  return { run, forms, bytes, dataDir };
}

test("the built-in Grok example submits both video fields and saves the Studio result", async t => {
  const { run, forms, bytes } = await setup(t);
  const args = JSON.parse(loadBuiltinSkillBody(id).body.split("```json")[1].split("```")[0]);
  assert.equal(args.model, model);
  assert.equal(args.aspectRatio, "16:9");
  assert.equal(args.resolution, "720p");
  const result = await run(args);
  assert.equal(result.ok, true, result.content.message);
  assert.equal(forms.length, 1);
  const [form] = forms;
  assert.equal(form.get("model"), model);
  assert.equal(form.get("resolution"), "720p");
  assert.equal(form.get("seconds"), "6");
  assert.equal(form.get("aspect_ratio"), "16:9");
  for (const field of ["image[]", "audio[]"]) assert.equal(form.has(field), false);
  assert.deepEqual(await readFile(result.content.result.path), bytes);
});

test("Grok preserves portrait and square ratios and uploads local references in the native form", async t => {
  const { run, forms, dataDir } = await setup(t);
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==", "base64");
  await writeFile(join(dataDir, "frame.png"), image);
  for (const aspectRatio of ["9:16", "1:1"]) {
    const result = await run({ model, prompt: "Dawn", aspectRatio, images: ["frame.png"], seconds: 4 });
    assert.equal(result.ok, true, result.content.message);
    const form = forms.at(-1);
    assert.equal(form.get("aspect_ratio"), aspectRatio);
    assert.equal(form.get("seconds"), "4");
    assert.deepEqual(Buffer.from(await form.get("image[]").arrayBuffer()), image);
  }
  assert.equal(forms.length, 2);
});

test("a Studio rejection never triggers a second submission without the ratio", async t => {
  const { run, forms } = await setup(t, "Grok uses fixed 720p and provider default aspect ratio");
  const result = await run({ model: "grok-imagine-video-1.5", prompt: "Dawn" });
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "INVALID_ARGUMENT");
  assert.equal(forms.length, 1);
  assert.equal(forms[0].get("model"), model);
  assert.equal(forms[0].get("aspect_ratio"), "16:9");
  assert.equal(forms[0].get("resolution"), "720p");
  assert.equal(forms[0].get("seconds"), "6");
});
