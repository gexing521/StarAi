import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readlink, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openableAttachmentPath } from "../electron/main/open-attachment-video.ts";

test("an extensionless stored MP4 gets an OS-openable name without copying bytes", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-mp4-open-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const attachments = join(dataDir, "attachments");
  await mkdir(attachments);
  const hash = "a".repeat(64);
  const stored = join(attachments, hash);
  await writeFile(stored, Buffer.alloc(512 * 1024 + 1));
  const storedReal = await realpath(stored);

  const alias = await openableAttachmentPath(dataDir, storedReal, "video/mp4");
  assert.equal(alias, join(dataDir, "openable-attachments", `${hash}.mp4`));
  assert.equal(await realpath(alias), storedReal);
  assert.equal(await readlink(alias), storedReal);
  assert.equal((await stat(alias)).size, 512 * 1024 + 1);
  assert.equal(await openableAttachmentPath(dataDir, storedReal, "video/mp4"), alias);
});

test("only a typed content-addressed MP4 is given an alias", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-mp4-open-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const file = join(dataDir, "clip.mp4");
  await writeFile(file, "video");
  const workspace = join(dataDir, "workspace");
  await mkdir(workspace);
  const hashNamedProjectFile = join(workspace, "b".repeat(64));
  await writeFile(hashNamedProjectFile, "project file");

  assert.equal(await openableAttachmentPath(dataDir, file, "video/mp4"), file);
  assert.equal(await openableAttachmentPath(dataDir, file, "text/plain"), file);
  assert.equal(await openableAttachmentPath(dataDir, hashNamedProjectFile, "video/mp4"), hashNamedProjectFile);
});

test("unsupported media can open in the OS with a safe extension without altering the stored blob", async t => {
  const dir = await mkdtemp(join(tmpdir(), "pi-media-open-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "attachments"));
  const blob = join(dir, "attachments", "d".repeat(64));
  await writeFile(blob, "original");
  const target = await realpath(blob);
  for (const [mime, ext] of [["audio/x-wav", "wav"], ["audio/mpeg", "mp3"], ["video/x-matroska", "mkv"]]) {
    const handoff = await openableAttachmentPath(dir, target, mime);
    assert.ok(handoff.endsWith("." + ext));
    assert.equal(await readFile(handoff, "utf8"), "original");
    await writeFile(handoff, "edited");
    assert.equal(await readFile(target, "utf8"), "original");
  }
  assert.equal(await openableAttachmentPath(dir, target, "audio/unknown"), target);
});

test("an occupied alias cannot redirect the OS handoff", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "pi-mp4-open-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const attachments = join(dataDir, "attachments");
  const aliases = join(dataDir, "openable-attachments");
  await Promise.all([mkdir(attachments), mkdir(aliases)]);
  const hash = "c".repeat(64);
  const stored = join(attachments, hash);
  await writeFile(stored, "video");
  await writeFile(join(aliases, `${hash}.mp4`), "different file");

  await assert.rejects(
    openableAttachmentPath(dataDir, await realpath(stored), "video/mp4"),
    /already occupied/,
  );
});
