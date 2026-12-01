import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createStarAiRequestCapture } from "../electron/main/star-ai-request-capture.ts";

const model = "claude-opus-5-5";
const sessionId = "f63026a0-065d-4dbf-b7db-7ed14d42131a";
const requestId = "202611301606321978379778268d9d6Fbhttc4o";

async function fixture(t, options = {}) {
  const data = await mkdtemp(join(tmpdir(), "starai-request-diagnostic-"));
  t.after(() => rm(data, { recursive: true, force: true }));
  const root = join(data, "diagnostics", "starai-requests");
  await mkdir(root, { recursive: true, mode: 0o700 });
  await writeFile(join(root, "arm.json"), JSON.stringify({ model, expiresAt: Date.now() + 60_000, ...options }));
  const observe = createStarAiRequestCapture(data);
  return { root, data, observe };
}

test("ordinary startup and stale markers do not capture a request", async (t) => {
  const { root, data, observe } = await fixture(t, { expiresAt: Date.now() - 1 });
  assert.equal(observe, undefined);
  assert.deepEqual(await readdir(root), []);
  assert.equal(createStarAiRequestCapture(data), undefined);
  await rm(root, { recursive: true });
  assert.equal(createStarAiRequestCapture(data), undefined);
  await assert.rejects(stat(root), { code: "ENOENT" });
});

test("the armed process correlates the current response and atomically stops on the first matching 400", async (t) => {
  const { root, data, observe } = await fixture(t, { sessionId });
  assert.equal(typeof observe, "function");
  assert.equal(createStarAiRequestCapture(data), undefined);
  const [dir] = await readdir(root);
  const folder = join(root, dir);
  const ready = JSON.parse(await readFile(join(folder, "ready.json"), "utf8"));
  assert.equal(ready.pid, process.pid);
  const body = { messages: [{ role: "user", content: "private fixture" }], metadata: { user_id: "unused secret" } };
  const route = { accountId: 1, group: "private group", model, sessionId };
  const mustSkip = () => assert.fail("filtered or stopped diagnostics read request data");
  await observe({ ...route, model: "other" }, mustSkip);
  await observe({ ...route, sessionId: undefined }, mustSkip);
  const read = status => () => ({
    body, requestBytes: 60, status, requestId, contentType: "text/event-stream; charset=utf-8",
  });
  await Promise.all([observe(route, read(200)), observe(route, read(400)), observe(route, mustSkip)]);
  assert.deepEqual((await readdir(folder)).sort(), ["001.json", "002.json", "ready.json"]);
  const contents = await readFile(join(folder, "002.json"), "utf8");
  assert.doesNotMatch(contents, /private fixture|private group|unused secret/);
  const record = JSON.parse(contents);
  assert.equal(record.requestBytes, 60);
  assert.equal(record.requestId, requestId);
  assert.equal(record.responseMime, "text/event-stream");
  assert.equal(record.status, 400);
  assert.equal(record.terminal, true);
  assert.equal(record.sessionId, sessionId);
  if (process.platform !== "win32") assert.equal((await stat(join(folder, "002.json"))).mode & 0o077, 0);
});
