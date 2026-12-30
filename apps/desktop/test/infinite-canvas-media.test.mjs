import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { GENERATED_MEDIA_MAX_BYTES } from "@pi-desktop/shared";
import { callWithCanvasMedia, consumeCanvasMedia } from "../electron/main/infinite-canvas-media.ts";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

async function fixture(t) {
  const dataDir = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "canvas-transfer-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const workspaceRoot = join(dataDir, "worktree");
  await mkdir(workspaceRoot);
  await writeFile(join(workspaceRoot, "output.png"), png);
  const attachment = `attachments/${"a".repeat(64)}`;
  await mkdir(join(dataDir, "attachments"));
  await writeFile(join(dataDir, attachment), png);
  const service = {};
  const controller = new AbortController();
  const options = {
    name: "canvas_insert_media", service, sessionId: "my-chat", projectId: "current",
    roots: { dataDir, workspaceRoot }, signal: controller.signal,
    current: () => controller.signal.throwIfAborted(),
    invoke: () => { throw new Error("Unexpected upstream call"); },
  };
  return { dataDir, workspaceRoot, service, attachment, options, controller };
}

test("local file arguments terminate in Main; the matching guest can fetch the bytes once", async t => {
  const { service, attachment, options } = await fixture(t);
  for (const localPath of ["output.png", attachment, "attachment:1"]) {
    const result = await callWithCanvasMedia({ ...options, args: { localPath, title: "Edited" },
      roots: { ...options.roots, attachmentRefs: [attachment], imageRefs: [attachment] },
      invoke: async input => {
        assert.deepEqual(Object.keys(input).sort(), ["storageKey", "title"]);
        assert.equal(input.title, "Edited");
        assert.match(input.storageKey, /^desktop-import:[a-f0-9-]{36}$/);
        const id = input.storageKey.split(":")[1];
        assert.equal(consumeCanvasMedia(id, {}).status, 404);
        const response = consumeCanvasMedia(id, service);
        assert.equal(response.headers.get("content-type"), "image/png");
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
        assert.equal(consumeCanvasMedia(id, service).status, 404);
        return { nodeId: "placed" };
      },
    });
    assert.equal(result.nodeId, "placed");
  }
});

test("reject outside, unbound, mislabeled and oversized files before MCP invocation", async t => {
  const { dataDir, workspaceRoot, attachment, options } = await fixture(t);
  const other = join(dataDir, "scratch", "another-chat");
  await mkdir(other, { recursive: true });
  await writeFile(join(other, "private.png"), png);
  await writeFile(join(workspaceRoot, "fake.png"), "not an image");
  await writeFile(join(workspaceRoot, "fake.wav"), png);
  await writeFile(join(workspaceRoot, "large.png"), png);
  await truncate(join(workspaceRoot, "large.png"), GENERATED_MEDIA_MAX_BYTES + 1);
  await symlink(other, join(workspaceRoot, "outside"), process.platform === "win32" ? "junction" : "dir");
  for (const localPath of [attachment, "fake.png", "fake.wav", "large.png", join(other, "private.png"), "outside/private.png",
    "../scratch/another-chat/private.png", "https://example.invalid/file.png"]) {
    await assert.rejects(callWithCanvasMedia({ ...options, args: { localPath } }), /workspace|unsupported|oversized/i);
  }
  await assert.rejects(callWithCanvasMedia({ ...options, args: { storageKey: "desktop-import:forged" } }), /Invalid/);
  await assert.rejects(callWithCanvasMedia({ ...options, args: { localPath: "output.png", storageKey: "other" } }), /Invalid/);
});

test("a retargeted or failed transfer cannot be consumed, and export must match the requested node", async t => {
  const { service, controller, options } = await fixture(t);
  let id;
  await assert.rejects(callWithCanvasMedia({ ...options, args: { localPath: "output.png" }, invoke: input => {
    id = input.storageKey.split(":")[1];
    throw Error("Stopped");
  } }), /Stopped/);
  assert.equal(consumeCanvasMedia(id, service).status, 404);
  await assert.rejects(callWithCanvasMedia({ ...options, name: "canvas_get_nodes", args: { ids: ["source"], exportMedia: true },
    invoke: async () => ({ content: [{ text: JSON.stringify({ projectId: "old", nodes: [{ id: "source", type: "video" }] }) }] }),
  }), /Invalid/);
  await assert.rejects(callWithCanvasMedia({ ...options, args: { localPath: "output.png" }, invoke: input => {
    id = input.storageKey.split(":")[1];
    controller.abort(new Error("Canvas changed"));
    return consumeCanvasMedia(id, service);
  } }), /Canvas changed/);
  assert.equal(consumeCanvasMedia(id, service).status, 404);
});
