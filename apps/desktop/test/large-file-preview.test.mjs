import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, open, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { register } from "node:module";
import { IPC } from "@pi-desktop/shared";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { readPreviewRange, readStoredImagePreview } = await import("../electron/main/read-preview-range.ts");
const { decodeTextPage, TEXT_PAGE_BYTES } = await import("../src/lib/documents/range-source.ts");
const { guardRemoteInvocation } = await import("../src/lib/remote-ipc-safety.ts");

test("a retained remote pane cannot use local preview channels", () => {
  for (const channel of [IPC.invoke.fsReadDocument, IPC.invoke.fsReadMediaUrl, IPC.invoke.fsReadPreviewRange]) {
    assert.throws(() => guardRemoteInvocation(channel, { sessionId: "remote:host:session", path: "a.mp4" }),
      { code: "CAPABILITY_UNAVAILABLE" });
    assert.doesNotThrow(() => guardRemoteInvocation(channel, { sessionId: "local", path: "a.mp4" }));
  }
});

test("a large image stream belongs to its originating scratch directory and never opens arbitrary output paths", async t => {
  const dir = await mkdtemp(join(tmpdir(), "image-owners-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mine = join(dir, "session-a"), other = join(dir, "session-b");
  await Promise.all([mkdir(mine), mkdir(other)]);
  const name = "generated-d6672e70-6342-4659-8057-1db0f453bbb0.png";
  const preview = path => readStoredImagePreview(path, "image/png", [dir], async () => mine, () => "pi-media://preview/result");
  for (const file of [join(mine, name), join(other, name), join(mine, "other.png")]) {
    await writeFile(file, "");
    await truncate(file, 22 * 1024 * 1024);
    const result = await preview(file);
    assert.equal(result.kind, "tooLarge");
    assert.equal(result.dataUrl, undefined);
    assert.equal(result.previewUrl, file === join(mine, name) ? "pi-media://preview/result" : undefined);
  }
});

test("large local previews retain one revision, bounded ranges, and workspace containment", async t => {
  const dir = await mkdtemp(join(tmpdir(), "preview-scope-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = join(dir, "project");
  await mkdir(project);
  const scope = { remoteFileWorkspace: async () => null, optionalWorkspaceRoot: async () => project,
    fsExtraRoots: async () => [], localFileStores: [] };
  const read = input => readPreviewRange(input, scope, () => "pi-media://preview/image");
  const path = "book.txt";
  const target = join(project, path);
  await writeFile(target, "start");
  const file = await open(target, "r+");
  const offset = 2 ** 31 + 41;
  await file.write(Buffer.from("tail"), 0, 4, offset);
  await file.close();
  await writeFile(target, Buffer.alloc(8200, 65), { flag: "r+" });
  const descriptor = await read({ path });
  assert.equal(descriptor.kind, "paged");
  assert.equal(descriptor.size, offset + 4);
  const request = { path, revision: descriptor.revision, offset, length: 4 };
  const last = await read(request);
  assert.equal(last.kind, "chunk");
  assert.equal(Buffer.from(last.bytes).toString(), "tail");
  for (const override of [{ length: 2 ** 30 }, { offset: -1 }, { offset: 0.5 }, { length: 0 },
    { revision: "wrong" }, { path: "../external" }, { sessionId: "remote:h:s" }]) {
    await assert.rejects(read({ ...request, ...override }));
  }
  await truncate(target, 20);
  await assert.rejects(read(request));
  await writeFile(join(dir, "external"), "outside");
  if (process.platform !== "win32") {
    await symlink(join(dir, "external"), join(project, "link"));
    await assert.rejects(read({ path: "link" }));
  }
  await writeFile(join(project, "data.bin"), Buffer.from([0, 1, 2]));
  assert.equal((await read({ path: "data.bin" })).kind, "binary");
});

test("page boundaries keep UTF-8 intact, even across a four-byte character", async () => {
  const text = "x".repeat(TEXT_PAGE_BYTES - 2) + "🌍星光";
  const bytes = new TextEncoder().encode(text);
  const source = { size: bytes.length, read: async (start, length) => bytes.slice(start, start + length) };
  assert.equal((await decodeTextPage(source, 0)) + (await decodeTextPage(source, 1)), text);
});
