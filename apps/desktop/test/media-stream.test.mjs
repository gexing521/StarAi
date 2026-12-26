import assert from "node:assert/strict";
import { mkdtemp, mkdir, open, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import test from "node:test";
import { previewStream } from "../electron/main/preview-stream.ts";

test("aborting a pending preview settles the reader and releases its handle exactly once", async () => {
  const abort = new AbortController();
  const reading = Promise.withResolvers();
  const gate = Promise.withResolvers();
  let released = 0;
  const response = previewStream(new Request("pi-media://preview/test", { signal: abort.signal }), 1, "audio/wav",
    () => { reading.resolve(); return gate.promise; }, async () => { released++; });
  const result = response.body.getReader().read();
  await reading.promise;
  abort.abort();
  await assert.rejects(result, { name: "AbortError" });
  assert.equal(released, 1);
  gate.resolve(new Uint8Array([42]));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(released, 1);
});

const { build } = createRequire(new URL("../../../packages/agent-runtime/package.json", import.meta.url))("esbuild");
const size = 3 * 1024 ** 3 + 123;
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "media-stream-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const view = join(dir, "main.mjs");
  await symlink(join(process.cwd(), "node_modules"), join(dir, "node_modules"), "junction");
  await build({
    entryPoints: ["electron/main/star-ai-media-protocol.ts"], bundle: true, packages: "external",
    platform: "node", format: "esm", outfile: view, plugins: [{
      name: "protocol",
      setup(builder) {
        builder.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "fixture" }));
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents: "export const app = {}; export const protocol = { handle(_, handler) { globalThis.testMedia = handler; } };",
        }));
      },
    }],
  });
  const api = await import(pathToFileURL(view));
  api.installGeneratedMediaProtocol(dir);
  const serve = globalThis.testMedia;
  delete globalThis.testMedia;
  const scratch = join(dir, "scratch", "session");
  await mkdir(scratch, { recursive: true });
  const target = join(await realpath(scratch), "large.mp4");
  const file = await open(target, "w");
  try {
    await file.write(Buffer.from("START"), 0, 5, 0);
    await file.write(Buffer.from("TAIL"), 0, 4, size - 4);
  } finally {
    await file.close();
  }
  const url = api.registerPreviewMediaTarget(target, "video/mp4");
  return { dir, target, url, api, serve: (src, range, method = "GET") =>
    serve(new Request(src, { method, headers: range == null ? {} : { range } })) };
}

test("side panel and scratch keep 3 GiB video seekable with bounded reads", async t => {
  const { url, serve } = await fixture(t);
  assert.doesNotMatch(url, /large|session/);
  for (const src of [url, "pi-media://scratch/session/large.mp4"]) {
    const head = await serve(src, null, "HEAD");
    assert.equal(head.status, 200, src);
    assert.equal(head.body, null);
    assert.equal(head.headers.get("content-length"), String(size));
    assert.equal(head.headers.get("accept-ranges"), "bytes");
    const full = await serve(src);
    assert.equal(full.status, 200);
    const reader = full.body.getReader();
    assert.ok((await reader.read()).value.length <= 256 * 1024);
    await reader.cancel();
    for (const [range, body, start] of [
      ["bytes=0-4", "START", 0], ["bytes=-4", "TAIL", size - 4],
      [`bytes=${size - 4}-`, "TAIL", size - 4], [`bytes=${size - 4}-${size + 50}`, "TAIL", size - 4],
    ]) {
      const response = await serve(src, range);
      assert.equal(response.status, 206);
      assert.equal(response.headers.get("content-range"), `bytes ${start}-${start + body.length - 1}/${size}`);
      assert.equal(response.headers.get("content-length"), String(body.length));
      assert.equal(response.headers.get("content-type"), "video/mp4");
      assert.equal(await response.text(), body);
    }
    for (const bad of ["bytes=-0", "bytes=7-5", `bytes=${size}-`, "bytes=0-2,5-7", "bad"]) {
      const rejected = await serve(src, bad);
      assert.equal(rejected.status, 416, bad);
      assert.equal(rejected.headers.get("content-range"), `bytes */${size}`);
      assert.equal(rejected.body, null);
    }
  }
});

test("streaming never expands a grant to a substituted link or unrecognized file", async t => {
  const { api, dir, target, url, serve } = await fixture(t);
  assert.equal(api.resolvePreviewMediaMime("file.html", "audio/wav"), null);
  assert.equal(api.resolvePreviewMediaMime("clip.webA")?.mediaKind, "audio");
  assert.equal(api.resolvePreviewMediaMime("film.ogv")?.mimeType, "video/ogg");
  assert.equal(api.resolvePreviewMediaMime("blob", "audio/x-wav")?.mimeType, "audio/wav");
  assert.equal((await serve("pi-media://preview/unknown")).status, 404);
  assert.equal((await serve(url, null, "POST")).status, 405);
  if (process.platform !== "win32") {
    const other = join(dir, "elsewhere.mp4");
    await writeFile(other, "wrong file");
    await rm(target);
    await symlink(other, target);
    assert.equal((await serve(url)).status, 404);
    assert.equal((await serve("pi-media://scratch/session/large.mp4")).status, 404);
  }
});
