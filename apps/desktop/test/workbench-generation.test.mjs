import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
import { CANVAS_DEFAULT_MODELS as models } from "@pi-desktop/shared";

register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { generateWorkbench } = await import("../electron/main/services/workbench-generation.ts");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const ok = data => Response.json({ success: true, data });
function fixture() {
  const calls = [];
  const video = { model: models.video, min_images: 0, max_images: 2, max_audio: 1, max_videos: 1,
    min_seconds: 2, max_seconds: 9, default_seconds: 6, resolutions: ["768p"], ratios: ["16:9"], prices: { "768p": 0.5 }, billing_mode: "per-second" };
  let active = true;
  const account = {
    studioAudio: async () => ({
      check: () => { if (!active) throw Error("signed out"); },
      models: () => ok({ models: [{ model: models.voice, price: 0.8, unit: "request" }] }),
      submit: form => {
        calls.push(form);
        return ok({ kind: "audio", id: "a".repeat(40), client_request_id: form.get("client_request_id"), model: form.get("model"), status: "completed", result_urls: ["ignored"] });
      },
      download: () => new Response(Buffer.from("ID3\x04\0\0\0\0\0\0sample"), { headers: { "content-type": "audio/mpeg" } }),
    }),
    workbenchChat: (model, body) => { calls.push({ model, body }); return Response.json({ choices: [{ message: { content: "ok" } }] }); },
    videoModels: () => [video],
    studioMedia: {
      submit: form => { calls.push(form); return ok({ id: "one", status: "completed", result_urls: [form.get("kind")] }); },
      download: kind => kind === "image" ? new Response(png) : new Response(Uint8Array.of(1, 2, 3), { headers: { "content-type": "video/mp4" } }),
    },
  };
  return { calls, video, transport: account.studioMedia, logout: () => { active = false; },
    run: (payload, signal = new AbortController().signal, approveAgent) => generateWorkbench(account, payload, signal, approveAgent) };
}
const text = { kind: "text", model: models.modelId, body: { messages: [{ role: "user", content: "hello" }], reasoning_effort: "high" } };
const image = { kind: "image", model: models.image, prompt: "a small boat" };
const audio = { kind: "audio", model: models.voice, prompt: "voice line", images: [{ type: "image/png", bytes: png }] };
const video = { kind: "video", model: models.video, prompt: "moving boat", seconds: 6, resolution: "720p" };

test("manual text, image, video and audio submit directly with the correct StarAI formats", async () => {
  const { calls, run } = fixture();
  const response = await run({ ...text, body: { ...text.body, group: "not-allowed", url: "file:///ignored", apiKey: "ignored" } });
  assert.equal(JSON.parse(response.body).choices[0].message.content, "ok");
  assert.deepEqual(calls[0], { model: models.modelId, body: { ...text.body, stream: false } });
  assert.equal((await run({ ...image, images: [{ type: "image/png", bytes: png }] })).files[0].mimeType, "image/png");
  assert.equal(calls[1].get("model"), models.image);
  assert.equal(calls[1].get("image[]").size, png.length);
  assert.equal(calls[1].get("resolution"), "2K");
  assert.equal(calls[1].get("aspect_ratio"), "16:9");
  assert.equal((await run(video)).files[0].mimeType, "video/mp4");
  assert.equal(calls[2].get("model"), "minimax-h3");
  assert.equal(calls[2].get("resolution"), "768p");
  assert.equal((await run(audio)).files[0].mimeType, "audio/mpeg");
  assert.equal(calls[3].get("model"), models.voice);
  assert.equal(calls[3].get("image[]").size, png.length);
  assert.equal(calls[3].get("confirm"), "true");
  assert.equal(calls.length, 4);
});

test("canvas video selection uses the current account profile and respects a supported 720p option", async () => {
  const f = fixture();
  Object.assign(f.video, { model: "catalog-video", resolutions: ["1080p", "720p"], prices: { "720p": 0.5, "1080p": 1 } });
  const selected = { ...video, model: f.video.model };
  await f.run(selected);
  assert.equal(f.calls[0].get("model"), selected.model);
  assert.equal(f.calls[0].get("resolution"), "720p");
  await assert.rejects(f.run(video), /unavailable/);
  await assert.rejects(f.run({ ...selected, seconds: 10 }));
  await assert.rejects(f.run({ ...selected, ratio: "9:16" }), /unavailable/);
  await assert.rejects(f.run({ ...selected, desktopRun: {} }, undefined, async () => {
    f.video.model = "replacement";
    return true;
  }), /terms changed/);
  f.video.model = "minimax_h3_768p";
  await assert.rejects(f.run({ ...selected, model: f.video.model }), /unavailable/);
  assert.equal(f.calls.length, 1);
});

test("Agent runs still require a live claim for every kind of generation", async () => {
  const f = fixture();
  for (const payload of [text, image, video, audio]) {
    const agent = { ...payload, desktopRun: {}, confirm: true };
    await assert.rejects(f.run(agent), /Invalid/);
    await assert.rejects(f.run(agent, undefined, async () => false), /cancelled/);
  }
  await assert.rejects(f.run({ ...video, desktopRun: {} }, undefined, async () => {
    f.video.prices["768p"] = 2;
    return true;
  }), /terms changed/);
  await assert.rejects(f.run({ ...text, desktopRun: {} }, undefined, async () => { f.logout(); return true; }), /signed out/);
  assert.equal(f.calls.length, 0);
});

test("manual requests still enforce input, pricing, cancellation and account checks", async () => {
  const f = fixture();
  await assert.rejects(f.run({ ...text, model: "another-provider" }));
  await assert.rejects(f.run({ ...audio, images: [] }), /Reference/);
  await assert.rejects(f.run({ ...audio, images: ["/a/path.jpg"] }));
  await assert.rejects(f.run({ ...image, count: 100 }));
  await assert.rejects(f.run({ ...video, seconds: 16 }));
  delete f.video.prices["768p"];
  await assert.rejects(f.run(video));
  await assert.rejects(f.run(image, AbortSignal.abort()), { name: "AbortError" });
  f.logout();
  await assert.rejects(f.run(text), /signed out/);
  assert.equal(f.calls.length, 0);
});

test("canvas media polls at 20s/60s and never fetches again after abort", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [payload, interval] of [[image, 20_000], [video, 60_000]]) {
    const { run, transport } = fixture();
    const controller = new AbortController();
    let reads = 0;
    const pending = () => ok({ id: "fixture", status: "running" });
    transport.submit = pending;
    transport.get = () => { reads++; return pending(); };
    const result = run(payload, controller.signal);
    const tick = async ms => {
      t.mock.timers.tick(ms);
      await new Promise(resolve => setImmediate(resolve));
    };
    await tick(0);
    for (const n of [0, 1]) {
      await tick(interval - 1);
      assert.equal(reads, n);
      await tick(1);
      assert.equal(reads, n + 1);
    }
    controller.abort();
    await assert.rejects(result, { errorCode: "MEDIA_CANCELLED" });
    await tick(interval * 2);
    assert.equal(reads, 2);
  }
});

test("a late completed response after cancellation cannot download or publish media", async () => {
  for (const payload of [image, video]) {
    const { run, transport } = fixture();
    const controller = new AbortController();
    const submitted = Promise.withResolvers();
    const late = Promise.withResolvers();
    let downloads = 0;
    transport.submit = () => { submitted.resolve(); return late.promise; };
    transport.download = () => { downloads++; throw Error("Unexpected download"); };
    const result = run(payload, controller.signal);
    await submitted.promise;
    controller.abort();
    late.resolve(ok({ id: "fixture", status: "completed", result_urls: ["late"] }));
    await assert.rejects(result, { errorCode: "MEDIA_CANCELLED" });
    assert.equal(downloads, 0);
  }
});
