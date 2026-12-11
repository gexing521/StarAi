"use strict";

const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const { DEFAULTS, LIMITS, fail, validateDocument } = require("./model.js");
const { readBody, stageBody, discardBody, syncDirectory } = require("./markdown-store.js");

function emptyDocument() {
  return { schemaVersion: 3, settings: { ...DEFAULTS }, entries: [], proposals: [] };
}

function serialize(document) {
  const text = JSON.stringify(document, null, 2) + "\n";
  if (Buffer.byteLength(text) > LIMITS.fileBytes) fail("CAPACITY", "Memory storage is full. Remove unused records first.");
  return text;
}

async function loadIndex(path) {
  let stat;
  try { stat = await fs.lstat(path); }
  catch (error) {
    if (error.code === "ENOENT") return emptyDocument();
    throw error;
  }
  if (!stat.isFile()) fail("STORAGE_INVALID", "Memory index is not a regular file. It was not overwritten.");
  const handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > LIMITS.fileBytes) fail("STORAGE_INVALID", "Invalid or oversized memory index. It was not overwritten.");
    const bytes = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== stat.size) fail("STORAGE_INVALID", "Memory storage changed while being read. Retry after reloading the plugin.");
    return JSON.parse(bytes.subarray(0, bytesRead).toString("utf8"));
  } finally { await handle.close(); }
}

async function hydrate(directory, index) {
  if (index?.schemaVersion !== 4) return validateDocument(index);
  if (!Array.isArray(index.entries)) {
    fail("STORAGE_INVALID", "Invalid memory index entries.");
  }
  // Validate identities, metadata and quotas before using any row for file I/O.
  const entries = index.entries.map(row => {
    if (!row || !Object.hasOwn(row, "bodyRef")) return row;
    if (Object.hasOwn(row, "content")) fail("STORAGE_INVALID", "Ambiguous memory body in index.");
    const { bodyRef, ...metadata } = row;
    return { ...metadata, content: "?" };
  });
  const logical = validateDocument({ ...index, schemaVersion: 3, entries });
  // Start with the logical snapshot's encoded size and replace each one-byte
  // placeholder as it is read. Total I/O and retained bodies are bounded by
  // the same limit as write(), without a second, incompatible entry-count cap.
  let bytes = Buffer.byteLength(JSON.stringify(logical, null, 2)) + 1;
  const checkBudget = () => {
    if (bytes > LIMITS.fileBytes) fail("STORAGE_INVALID", "Hydrated memory exceeds its size limit.");
  };
  checkBudget();
  for (const [i, row] of index.entries.entries()) {
    if (!Object.hasOwn(row, "bodyRef")) continue;
    entries[i].content = await readBody(directory, row);
    bytes += Buffer.byteLength(JSON.stringify(entries[i].content)) - 3; // replaces '"?"'
    checkBudget();
  }
  return validateDocument(logical);
}

// The service serializes operations and owns this private directory. Index and
// hydrated document always represent the same committed generation.
function createStore(getDataPath) {
  let cached = null;
  let committed = null;
  let directory = null;

  async function location() {
    directory ??= await getDataPath();
    if (typeof directory !== "string" || !directory) fail("UNAVAILABLE", "The host did not provide a private data directory.");
    return join(directory, "memory.v1.json");
  }

  async function load() {
    if (cached) return;
    const path = await location();
    try {
      const index = await loadIndex(path);
      cached = await hydrate(directory, index);
      committed = index;
    } catch (error) {
      if (error instanceof SyntaxError) fail("STORAGE_INVALID", "Memory storage contains invalid JSON. It was not overwritten.");
      if (error.code?.startsWith("MEMORY_")) throw error;
      fail("STORAGE_IO", "Memory storage could not be read. Check the plugin data directory permissions.");
    }
  }

  async function read() {
    await load();
    return structuredClone(cached);
  }

  async function write(next, guard) {
    const snapshot = validateDocument(structuredClone(next));
    const logicalText = serialize(snapshot); // splitting storage must not bypass the old size budget
    await load(); // direct write callers must not overwrite an unread/invalid index
    const path = await location();
    const temp = `${path}.${randomUUID()}.tmp`;
    const previous = new Map(committed.entries.map(row => [row.id, row]));
    const priorContent = new Map(cached.entries.map(row => [row.id, row.content]));
    const staged = [];
    const dirtyDirs = new Set();
    let tempCreated = false;
    let published = false;
    try {
      await guard();
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const entries = [];
      const stale = new Set(committed.entries.filter(row => Object.hasOwn(row, "bodyRef")));
      for (const entry of snapshot.entries) {
        const prior = previous.get(entry.id);
        if (prior && !Object.hasOwn(prior, "bodyRef")) {
          entries.push(entry); // schema 3 and legacy rows of mixed indexes stay inline
          continue;
        }
        const { content, ...metadata } = entry;
        let bodyRef;
        // All references were verified at load (or staged by this writer).
        // Reuse immutable bodies without opening every file on a settings edit.
        if (prior && prior.owner === entry.owner && prior.scope === entry.scope && priorContent.get(entry.id) === content) {
          bodyRef = prior.bodyRef;
          stale.delete(prior);
        } else {
          bodyRef = await stageBody(directory, entry, staged, dirtyDirs);
        }
        entries.push({ ...metadata, bodyRef });
      }
      const index = committed.schemaVersion === 4 || entries.some(row => Object.hasOwn(row, "bodyRef"))
        ? { ...snapshot, schemaVersion: 4, entries } : snapshot;
      const text = index === snapshot ? logicalText : serialize(index);
      // Persist body directory entries before publishing references to them.
      for (const dir of dirtyDirs) await syncDirectory(dir);
      const handle = await fs.open(temp, "wx", 0o600);
      tempCreated = true;
      try {
        await handle.writeFile(text, "utf8");
        await handle.sync();
      } finally { await handle.close(); }
      await guard();
      await fs.rename(temp, path);
      published = true;
      committed = index;
      cached = snapshot;
      // After rename we must never report rollback. If the directory flush
      // fails, retain the old bodies too: recovery might see the old index.
      // Windows has no Node directory-flush primitive. Retain unreferenced
      // old files there; a normal restart does not prove power-loss durability.
      // Never guess which crash remnants are safe by scanning the body tree.
      try { if (!await syncDirectory(directory)) return; }
      catch { console.error("[official-enhancements] memory index directory sync failed"); return; }
      for (const row of stale) await discardBody(directory, row);
    } catch (error) {
      if (error.code?.startsWith("MEMORY_")) throw error;
      fail("STORAGE_IO", "Memory could not be saved. The previous snapshot was retained.");
    } finally {
      if (!published) {
        if (tempCreated) {
          try { await fs.unlink(temp); }
          catch (error) { if (error.code !== "ENOENT") console.error("[official-enhancements] memory temporary-file cleanup failed"); }
        }
        for (const row of staged) await discardBody(directory, row);
      }
    }
  }

  return { read, write };
}

module.exports = { createStore };
