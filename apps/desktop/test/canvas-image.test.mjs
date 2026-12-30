import assert from "node:assert/strict";
import { register } from "node:module";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CANVAS_DEFAULT_MODELS, IPC, isCanvasImage } from "@pi-desktop/shared";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { registerStarAiIpc } = await import("../electron/main/ipc/star-ai-ipc.ts");

test("canvas generates via the authorized media transport, never a chat turn", async t => {
  const temp = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "canvas-test-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const session = { id: "s", projectPath: temp, mode: "agent", permissionMode: "auto" };
  const gates = [], submissions = [], handlers = new Map();
  let allow = true;
  const host = { async call(method, params) {
    if (method === "session.get") return { session };
    assert.equal(method, "tools.execute");
    gates.push(params);
    return { ok: allow };
  } };
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const account = { isSignedIn: async () => true, studioMedia: {
    submit: async form => {
      submissions.push(form);
      return Response.json({ success: true, data: { id: "1", status: "completed", result_urls: ["local"], billed_amount: 0.12 } });
    },
    download: async () => new Response(png),
  } };
  const frame = {};
  registerStarAiIpc({ handleWithEvent: (key, handler) => handlers.set(key, handler), assertMainWindowSender() {} }, account, () => host, { dataDir: temp });
  const run = (extra = {}, senderFrame = frame) => handlers.get(IPC.invoke.canvasImage)({ senderFrame, sender: { mainFrame: frame } },
    { sessionId: "s", projectPath: temp, model: CANVAS_DEFAULT_MODELS.image, prompt: "Dawn", aspectRatio: "16:9", ...extra });
  await assert.rejects(run({}, {}));
  await assert.rejects(run({ reference: "../outside.png" }));
  await assert.rejects(run({ model: "unknown" }));
  session.mode = "plan";
  await assert.rejects(run());
  session.mode = "agent";
  allow = false;
  await assert.rejects(run());
  assert.equal(submissions.length, 0);
  allow = true;
  const firstOut = await run();
  const path = firstOut.path;
  assert.equal(firstOut.cost, 0.12);
  assert.ok(isCanvasImage(path));
  assert.deepEqual(await readFile(join(temp, path)), png);
  const { path: next } = await run({ reference: path, prompt: "Snow" });
  assert.notEqual(path, next);
  assert.equal(gates.at(-1).toolName, "GenerateImages");
  assert.deepEqual(gates.at(-1).args.items[0].images, [path]);
  assert.equal(submissions[1].get("model"), CANVAS_DEFAULT_MODELS.image);
  assert.equal(submissions[1].get("image[]").size, png.length);
  const references = [next, path];
  await run({ references, prompt: "Both characters in one scene" });
  assert.deepEqual(gates.at(-1).args.items[0].images, references);
  assert.equal(submissions[2].getAll("image[]").length, 2);
  for (const bad of [{ references, reference: path }, { references: [] }, { references: [next, next] },
    { references: [path, "../file.png"] }, { references: Array(5).fill(path) }]) await assert.rejects(run(bad));
  await rm(join(temp, "Canvas"), { recursive: true });
  await symlink(temp, join(temp, "Canvas"), "junction");
  await assert.rejects(run());
  assert.equal(submissions.length, 3);
});
