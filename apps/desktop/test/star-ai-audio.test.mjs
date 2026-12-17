import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { StarAiSession, STARAI_ORIGIN, STARAI_REFRESH } = await import("../electron/main/star-ai-session.ts");
const { createAudioGenerationTool } = await import("../electron/main/services/audio-generation-service.ts");
const { parseGeneratedAudioPayload } = await import("../src/features/chat/transcript/generated-audio.ts");
const id = "a".repeat(40);
const voice = "zh_female_tuanzi_uranus_bigtts";
const model = "starai-doubao-seed-audio-1-5";
const mp3 = Buffer.from("ID3\x04\0\0\0\0\0\0sample");
const media = () => new Response(mp3, { headers: { "content-type": "audio/mpeg" } });
const ok = data => Response.json({ success: true, data });
const done = { id, kind: "audio", model, status: "completed", result_urls: ["https://untrusted.invalid/1", "2"], billed_amount: 0.46 };

async function fixture(t, dispatch, signedIn = true) {
  const dataDir = await mkdtemp(join(tmpdir(), "starai-audio-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const scratch = join(dataDir, "scratch", "chat");
  const projectPath = join(dataDir, "project");
  await mkdir(projectPath);
  const requests = [];
  const session = new StarAiSession(async (url, init) => {
    const target = new URL(url);
    assert.equal(target.origin, STARAI_ORIGIN);
    assert.equal(init.redirect, "error");
    if (target.pathname === STARAI_REFRESH) return ok({ user: { id: 12 }, session: { sid: "login" }, access_token: "mock-session", access_expires_at: Date.now() / 1000 + 900 });
    assert.equal(init.headers.get("Authorization"), "Bearer mock-session");
    assert.ok(target.pathname.startsWith("/pg/studio/"));
    const route = target.pathname.slice("/pg/studio/".length) + target.search;
    requests.push(route);
    return dispatch(route, init);
  }, async () => signedIn);
  const tool = createAudioGenerationTool({ dataDir, getStarAi: () => session, getHost: () => ({
    call: async method => method === "session.getScratchPath" ? { path: scratch } : { session: { projectPath } },
  }) });
  const invoke = (args, signal = new AbortController().signal) => tool({ args, signal, sessionId: "chat", toolCallId: "call1" });
  return { invoke, scratch, dataDir, requests, session, projectPath };
}

test("sign in, list prices, search and play a free official preview in the chat", async t => {
  const { invoke, requests } = await fixture(t, route => {
    if (route === "audio/models") return ok({ models: [{ model, price: 0.046 }] });
    if (route.startsWith("audio/voices?")) return ok({ total: 1, offset: 0, voices: [{ id: voice }] });
    return media();
  });
  assert.equal((await invoke({ listModels: true })).content.models[0].price, 0.046);
  assert.equal((await invoke({ searchVoices: "团子", limit: 1 })).content.voices[0].id, voice);
  const result = await invoke({ previewVoice: voice });
  const parsed = parseGeneratedAudioPayload(result.content);
  assert.equal(parsed.kind, "audio-preview");
  assert.match(parsed.files[0].trustedUrl, /^pi-media:\/\/scratch\/chat\/audio-preview-/);
  assert.deepEqual(await readFile(parsed.files[0].path), mp3);
  assert.deepEqual(requests, ["audio/models", `audio/voices?query=${encodeURIComponent("团子")}&offset=0&limit=1`, `audio/voices/${voice}`]);
});

const defaults = {
  audio: [], confirm: false, image: " ", instrumental: false, limit: 1, listModels: false,
  lyrics: "", model, offset: 0, outputFormat: "mp3", previewVoice: " ", prompt: " ",
  returnVideo: false, searchVoices: "", taskId: " ", version: "standard", video: " ",
  vocalGender: "auto", voiceIds: [],
};
const approved = { ...defaults, confirm: true, prompt: "five seconds", outputFormat: "wav" };

for (const [name, input, params] of [
  ["text", {}, { output_format: "wav" }],
  ["reference", { model: `${model}-reference`, voiceIds: [voice] }, { output_format: "wav", voice_id: [voice] }],
  ["sync", { model: `${model}-sync`, video: "ball.mp4", returnVideo: true }, { output_format: "wav", return_video: true }],
  ["music", { model: "starai-music", outputFormat: "mp3", lyrics: "verse", version: "creative", vocalGender: "f" },
    { lyrics: "verse", version: "creative", make_instrumental: "song", vocal_gender: "f" }],
]) {
  test(`schema-filled ${name} sends one approved generation with only model parameters`, async t => {
    const args = { ...approved, ...input };
    const forms = [];
    const { invoke, projectPath } = await fixture(t, (route, init) => {
      if (route !== "generations") return media();
      forms.push(init.body);
      return ok({ ...done, model: args.model, client_request_id: init.body.get("client_request_id") });
    });
    if (name === "sync") await writeFile(join(projectPath, "ball.mp4"), Buffer.from("\0\0\0\x18ftypisom\0\0\0\0isommp42"));
    const result = await invoke(args);
    assert.equal(result.ok, true, JSON.stringify(result.content));
    assert.equal(forms.length, 1);
    assert.equal(forms[0].get("model"), args.model);
    assert.equal(forms[0].get("confirm"), "true");
    assert.equal(forms[0].has("video[]"), name === "sync");
    assert.deepEqual(JSON.parse(forms[0].get("params")), params);
  });
}

test("filled preview, recovery and empty voice search remain read-only", async t => {
  const { invoke, requests } = await fixture(t, route => route.startsWith("audio/voices?")
    ? ok({ voices: [], total: 0, offset: 0 }) : route === `generations/${id}` ? ok(done) : media());
  assert.equal((await invoke(defaults)).content.kind, "audio-voices");
  assert.equal((await invoke({ ...defaults, previewVoice: voice })).content.kind, "audio-preview");
  assert.equal((await invoke({ ...defaults, taskId: id })).content.kind, "generated-audio");
  assert.ok(!requests.includes("generations"));
});

test("filled generation rejects mixed actions and unsafe defaults before any request", async t => {
  const { invoke, requests } = await fixture(t, () => media());
  for (const extra of [{ confirm: false }, { confirm: "true" }, { listModels: true }, { prompt: "\u200b" },
    { searchVoices: "alto" }, { previewVoice: voice }, { taskId: id }, { offset: 2 }, { limit: 31 },
    { image: "x.png" }, { model: "unknown" }, { voiceIds: [voice] }, { returnVideo: true }, { unknown: 1 },
    { version: "fast" }, { vocalGender: "m" }, { instrumental: true }, { lyrics: "lyrics" }]) {
    assert.equal((await invoke({ ...approved, ...extra })).errorCode, "INVALID_ARGUMENT", JSON.stringify(extra));
  }
  assert.deepEqual(requests, []);
});

for (const [prompt, path] of [["listModels", "no"], ["list", "/dev/null"]]) {
  test(`filled ${prompt} discovery only requests the audio catalog`, async t => {
    const args = { ...defaults, listModels: true, model: "starai-music", prompt,
      previewVoice: "none", taskId: "none", image: path, video: path };
    const { invoke, requests } = await fixture(t, (_, init) => {
      assert.equal(init.method ?? "GET", "GET");
      assert.ok(!init.body);
      return ok({ models: [{ model, price: 0.046 }] });
    });
    const result = await invoke(args);
    assert.equal(result.content.kind, "audio-models");
    assert.equal(result.content.models[0].price, 0.046);
    for (const conflict of [{ confirm: true }, { prompt: "speech" }, { taskId: id }, { previewVoice: voice },
      { image: "photo.jpg" }, { video: "demo.mp4" }, { searchVoices: "alto" }, { lyrics: "verse" },
      { listModels: false, confirm: true }]) {
      assert.equal((await invoke({ ...args, ...conflict })).errorCode, "INVALID_ARGUMENT");
    }
    assert.deepEqual(requests, ["audio/models"]);
  });
}

test("schema-filled discovery stays read-only and rejects real conflicting inputs", async t => {
  const { invoke, requests } = await fixture(t, route => route === "audio/models"
    ? ok({ models: [{ model }] }) : ok({ voices: [{ id: voice }], total: 1, offset: 0 }));
  const filled = { ...defaults, listModels: true };
  for (const args of [filled, { ...filled, image: "\u200b", model: "starai-music", limit: 5 }]) {
    assert.equal((await invoke(args)).content.kind, "audio-models");
  }
  assert.equal((await invoke({ ...filled, listModels: false, searchVoices: "alto" })).content.kind, "audio-voices");
  for (const conflict of [{ confirm: true }, { prompt: "speech" }, { taskId: id }, { previewVoice: voice },
    { searchVoices: "alto" }, { image: "ref.jpg" }, { audio: ["a.wav"] }, { unknown: true }]) {
    assert.equal((await invoke({ ...filled, ...conflict })).errorCode, "INVALID_ARGUMENT");
  }
  assert.deepEqual(requests, ["audio/models", "audio/models", "audio/voices?query=alto&offset=0&limit=1"]);
});

test("rejects unconfirmed, ambiguous, incompatible, and URL-based requests before submission", async t => {
  const { invoke, requests } = await fixture(t, () => media());
  for (const args of [{ prompt: "speech" }, { listModels: true, prompt: "a" }, { searchVoices: "", confirm: true },
    { previewVoice: "../other" }, { taskId: "../other" }, { searchVoices: "", limit: 31 },
    ...[{ audio: ["https://invalid/a"] }, { model, voiceIds: [voice] }, { image: "a", voiceIds: [voice] },
      { voiceIds: Array(6).fill(voice), audio: ["a"] }, { video: "a", lyrics: "x" }, { model: `${model}-sync` },
      { returnVideo: true }, { model: "starai-music", outputFormat: "wav" }, { model: "other" }, { params: {} }]
      .map(extra => ({ prompt: "test", confirm: true, ...extra }))]) {
    assert.equal((await invoke(args)).errorCode, "INVALID_ARGUMENT", JSON.stringify(args));
  }
  assert.deepEqual(requests, []);
});

test("approved local speech references, automatic polling, two private files, no remote result URL", async t => {
  let form;
  const { invoke, requests, projectPath } = await fixture(t, (route, init) => {
    if (route === "generations") {
      form = init.body;
      return ok({ ...done, client_request_id: form.get("client_request_id"), status: "queued" });
    }
    return route === `generations/${id}` ? ok(done) : media();
  });
  await writeFile(join(projectPath, "voice.mp3"), mp3);
  const result = await invoke({ prompt: "@音频2 hello", voiceIds: [voice], audio: ["voice.mp3"], outputFormat: "wav", confirm: true });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(form.get("kind"), "audio");
  assert.equal(form.get("model"), `${model}-reference`);
  assert.equal(form.get("audio[]").size, mp3.length);
  assert.deepEqual(JSON.parse(form.get("params")), { voice_id: [voice], output_format: "wav" });
  assert.equal(form.get("confirm"), "true");
  assert.deepEqual(requests, ["generations", `generations/${id}`, `generations/${id}/content?index=0`, `generations/${id}/content?index=1`]);
  assert.doesNotMatch(JSON.stringify(result), /mock-session|untrusted.invalid/);
  assert.equal(result.content.billedAmount, 0.46);
  const parsed = parseGeneratedAudioPayload(result.content);
  assert.equal(parsed.files.length, 2);
  assert.equal(parsed.taskId, id);
  if (process.platform !== "win32") assert.equal((await stat(parsed.files[0].path)).mode & 0o777, 0o600);
});

test("lost submit response returns a stable read-only recovery ID and never retries the charge", async t => {
  let form;
  const { invoke, requests } = await fixture(t, (route, init) => {
    if (init.method === "POST") { form = init.body; throw new Error("secret detail"); }
    if (route.startsWith("audio/requests/")) return ok({ ...done, client_request_id: form.get("client_request_id") });
    return media();
  });
  const result = await invoke({ prompt: "piano", model: "starai-music", instrumental: true, version: "creative", confirm: true });
  assert.equal(result.ok, false);
  assert.doesNotMatch(JSON.stringify(result), /secret detail/);
  assert.deepEqual(JSON.parse(form.get("params")), { make_instrumental: "instrumental", version: "creative" });
  const taskId = result.content.taskId;
  assert.match(taskId, /^audio_[a-f0-9]{48}$/);
  assert.equal((await invoke({ taskId })).ok, true);
  assert.equal(requests[1], `audio/requests/${taskId}`);
  assert.equal(requests.filter(route => route === "generations").length, 1);
});

test("private downloads clean up partial results on corrupt MIME, oversize, logout or abort", async t => {
  for (const failure of ["mime", "size", "switch", "abort", "content"]) {
    const stop = new AbortController();
    const { invoke, session, scratch } = await fixture(t, route => {
      if (route === `generations/${id}`) return ok(done);
      if (route.endsWith("=0")) return media();
      if (failure === "switch") session.forget();
      if (failure === "abort") stop.abort();
      if (failure === "size") return new Response(mp3, { headers: { "content-type": "audio/mpeg", "content-length": "999999999" } });
      if (failure === "mime") return new Response(mp3, { headers: { "content-type": "text/html" } });
      if (failure === "content") return new Response("not an audio file", { headers: { "content-type": "audio/mpeg" } });
      return media();
    });
    const result = await invoke({ taskId: id }, stop.signal);
    assert.equal(result.ok, false);
    assert.equal(result.content.taskId, id);
    assert.deepEqual(await readdir(scratch), []);
  }
});

test("no session, rejected login or account change never triggers a second POST", async t => {
  for (const state of ["absent", "unauthorized", "changed"]) {
    const { invoke, session, requests } = await fixture(t, () => {
      if (state === "changed") session.forget();
      return new Response(null, { status: state === "unauthorized" ? 401 : 200 });
    }, state !== "absent");
    assert.equal((await invoke({ prompt: "test", confirm: true })).errorCode, "STARAI_LOGIN_REQUIRED");
    assert.equal(requests.length, state === "absent" ? 0 : 1);
  }
});

test("symlinks outside the project or session cannot supply uploads or receive results", async t => {
  const { invoke, requests, dataDir, projectPath, scratch } = await fixture(t, () => media());
  await writeFile(join(dataDir, "private.mp3"), mp3);
  await symlink(join(dataDir, "private.mp3"), join(projectPath, "ref.mp3"));
  assert.equal((await invoke({ prompt: "test", audio: ["ref.mp3"], confirm: true })).ok, false);
  await rm(scratch, { recursive: true });
  await symlink(projectPath, scratch, "dir");
  assert.equal((await invoke({ previewVoice: voice })).ok, false);
  assert.deepEqual(requests, []);
});
