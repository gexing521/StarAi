"use strict";

const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const { join } = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { fail, limitsFor } = require("./model.js");

const digest = (value) => createHash("sha256").update(value).digest("hex");
const refPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-([0-9a-f]{64})\.md$/;
const invalid = () => fail("STORAGE_INVALID", "A memory body is missing or invalid. The index was not overwritten.");

// No index-supplied path is followed. Bind each nonce/digest to its validated
// entry ID and owner, even on case-insensitive filesystems.
function bodyLocation(root, entry, ref) {
  if (typeof ref !== "string" || !refPattern.test(ref)) invalid();
  const base = join(root, "memory-markdown");
  const owner = join(base, entry.scope === "user" ? "user" : `project-${digest(entry.owner)}`);
  return { base, owner, path: join(owner, `${digest(entry.id)}-${ref}`) };
}

async function syncDirectory(path) {
  // Node cannot open directory handles for syncing on Windows.
  if (process.platform === "win32") return false;
  const handle = await fs.open(path, "r");
  try { await handle.sync(); } finally { await handle.close(); }
  return true;
}

async function checkedDir(path, create) {
  if (create) {
    try { await fs.mkdir(path, { mode: 0o700 }); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
  }
  if (!(await fs.lstat(path)).isDirectory()) invalid(); // excludes symlinks
}

async function readBody(root, entry) {
  const { base, owner, path } = bodyLocation(root, entry, entry.bodyRef);
  try {
    await checkedDir(base, false);
    await checkedDir(owner, false);
    if (!(await fs.lstat(path)).isFile()) invalid();
    const handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > limitsFor(entry.scope).contentChars * 4) invalid();
      const bytes = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      const body = bytes.subarray(0, bytesRead);
      if (bytesRead !== stat.size || digest(body) !== refPattern.exec(entry.bodyRef)[1]) invalid();
      const text = body.toString("utf8");
      if (!Buffer.from(text).equals(body)) invalid();
      return text;
    } finally { await handle.close(); }
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) invalid();
    throw error;
  }
}

async function stageBody(root, entry, staged, dirtyDirs) {
  const bytes = Buffer.from(entry.content, "utf8");
  if (bytes.toString("utf8") !== entry.content) fail("INVALID_INPUT", "Memory content must be valid Unicode text.");
  const bodyRef = `${randomUUID()}-${digest(bytes)}.md`;
  const { base, owner, path } = bodyLocation(root, entry, bodyRef);
  await checkedDir(base, true);
  await checkedDir(owner, true);
  const handle = await fs.open(path, "wx", 0o600);
  staged.push({ ...entry, bodyRef }); // only files we actually created
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally { await handle.close(); }
  dirtyDirs.add(owner);
  dirtyDirs.add(base);
  dirtyDirs.add(root);
  return bodyRef;
}

async function discardBody(root, entry) {
  try {
    const { base, owner, path } = bodyLocation(root, entry, entry.bodyRef);
    await checkedDir(base, false);
    await checkedDir(owner, false);
    await fs.unlink(path);
  } catch (error) {
    if (error.code !== "ENOENT") console.error("[official-enhancements] memory body cleanup failed");
  }
}

module.exports = { readBody, stageBody, discardBody, syncDirectory };
