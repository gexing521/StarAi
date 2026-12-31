import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Only the pinned CLI's public content collections. Never import credentials,
// plugin code, locks, workspace identity or the last selected editor.
const collections = new Set(["projects", "assets", "library", "works", "records", "chats", "scripts"]);
const legacyScope = /^(?:[a-f0-9]{64}|unassigned)$/;

async function digest(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

type Catalog = { key: string; value: { version: number; state: Record<string, unknown> } };

async function catalog(path: string) {
  const row: Catalog = JSON.parse(await readFile(path, "utf8"));
  if (row.key !== "state" || !row.value?.state) throw new Error("Invalid canvas catalog");
  return row;
}

// Library and script indexes are singleton rows shared by all boards.
// Keep the original IDs used by node references and collapse identical copies.
async function mergeCatalog(source: string, target: string) {
  const current = await catalog(target);
  const incoming = await catalog(source);
  if (current.value.version !== incoming.value.version) throw new Error("Incompatible canvas catalogs");
  const state = current.value.state;
  for (const [key, items] of Object.entries(incoming.value.state)) {
    if (!Object.hasOwn(state, key)) {
      Object.defineProperty(state, key, { value: items, enumerable: true });
      continue;
    }
    const existing = state[key];
    if (JSON.stringify(existing) === JSON.stringify(items)) continue;
    if (!Array.isArray(existing) || !Array.isArray(items)) throw new Error("Conflicting canvas settings");
    const byId = new Map(existing.map(item => [item?.id ?? JSON.stringify(item), item]));
    for (const item of items) {
      const id = item?.id ?? JSON.stringify(item);
      if (byId.has(id) && JSON.stringify(byId.get(id)) !== JSON.stringify(item)) {
        throw new Error("Conflicting canvas catalog entries");
      }
      byId.set(id, item);
    }
    state[key] = [...byId.values()];
  }
  await writeFile(target, JSON.stringify(current));
}

async function copyCollection(source: string, target: string, collection: string) {
  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const item of await readdir(source, { withFileTypes: true })) {
    if (item.name.startsWith(".")) continue;
    const from = join(source, item.name);
    const to = join(target, item.name);
    if (item.isDirectory()) {
      await copyCollection(from, to, "");
      continue;
    }
    if (!item.isFile()) throw new Error("Invalid canvas storage entry");
    try {
      await copyFile(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if ((collection === "library" || collection === "scripts") && item.name === "state.json") {
        await mergeCatalog(from, to);
      } else if (await digest(from) !== await digest(to)) {
        // Do not silently bind a board's conversations or nodes to another file.
        throw new Error("Conflicting canvas storage IDs");
      }
    }
  }
}

/** Publish once, before starting the CLI. Never resurrect a subsequently deleted board. */
export async function prepareCanvasDirectory(dataDir: string) {
  const root = join(dataDir, "infinite-canvas");
  const shared = join(root, ".shared");
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory()) throw new Error("Invalid canvas storage root");
  try {
    if (!(await lstat(shared)).isDirectory()) throw new Error("Invalid canvas library");
    return shared;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const staging = await mkdtemp(join(root, ".import-"));
  try {
    for (const scope of await readdir(root, { withFileTypes: true })) {
      if (!scope.isDirectory() || !legacyScope.test(scope.name)) continue;
      const directory = join(root, scope.name);
      for (const item of await readdir(directory, { withFileTypes: true })) {
        if (!collections.has(item.name)) continue;
        if (!item.isDirectory()) throw new Error("Invalid canvas collection");
        await copyCollection(join(directory, item.name), join(staging, item.name), item.name);
      }
    }
    await rename(staging, shared);
    return shared;
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}
