import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { EventEmitter } from "node:events";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { fileManagerPreview, installFileManagerStreams, isFileManagerStream } = await import("../electron/main/file-manager-stream.ts");

test("File Manager streams large media in its own partition through authorized range reads", async () => {
  let serve;
  let active = "/workspace";
  const caller = new EventEmitter();
  caller.session = { protocol: { handle(scheme, callback) { assert.equal(scheme, "pi-media"); serve = callback; } } };
  caller.isDestroyed = () => false;
  caller.id = 42;
  installFileManagerStreams(caller.session);
  const file = { ok: true, kind: "tooLarge", path: "video.mp4", size: 3 * 1024 ** 3, mtimeMs: 123 };
  const calls = [];
  const invoke = async (channel, input) => {
    if (channel === "workspace.get") return { path: active };
    if (channel === "fs.stat") return { size: file.size, mtimeMs: file.mtimeMs };
    assert.equal(channel, "fs.readRange");
    calls.push(input);
    return { bytes: new Uint8Array([10, 20, 30]), totalSize: file.size };
  };
  const result = await fileManagerPreview(caller, file, { workspacePath: active }, invoke);
  assert.equal(result.kind, "media");
  assert.equal(result.mime, "video/mp4");
  assert.equal(isFileManagerStream("pi.file-manager", result.dataUri), true);
  assert.equal(isFileManagerStream("other", result.dataUri), false);
  assert.equal(isFileManagerStream("pi.file-manager", "pi-media://scratch/not-allowed.mp4"), false);
  assert.equal(calls.length, 0);
  const request = () => serve(new Request(result.dataUri, { headers: { Range: "bytes=-3" } }));
  const response = await request();
  assert.equal(response.status, 206);
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [10, 20, 30]);
  assert.deepEqual(calls, [{ path: file.path, byteOffset: file.size - 3, length: 3 }]);
  active = "/other";
  assert.equal((await request()).status, 404);
  active = "/workspace";
  caller.emit("destroyed");
  assert.equal((await request()).status, 404);
  assert.equal(calls.length, 1);
  for (const input of [{ ...file, path: "secret.txt" }, { ...file, ok: false }, { ...file, path: "../clip.mp4" }]) {
    assert.equal(await fileManagerPreview(caller, input, {}, invoke), input);
  }
});
