// Stapling a DMG changes its bytes after electron-builder emits latest-mac.yml.
import { readdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { buildBlockMap } = require("app-builder-lib/out/targets/blockmap/blockmap");
const yaml = require("js-yaml");
const dir = process.argv[2] ?? "apps/desktop/release";
const dmgNames = (await readdir(dir)).filter(name => name.endsWith(".dmg"));
if (dmgNames.length !== 1) throw new Error("Expected one stapled DMG in " + dir);
const name = dmgNames[0];
const manifestPath = join(dir, "latest-mac.yml");
const feed = yaml.load(await readFile(manifestPath, "utf8"));
const entry = feed.files.find(file => file.url === name);
if (!entry) throw new Error("Missing macOS feed entry for " + name);

const artifact = join(dir, name);
const map = artifact + ".blockmap";
Object.assign(entry, await buildBlockMap(artifact, "gzip", map + ".tmp"));
if (feed.path === name) feed.sha512 = entry.sha512;
await writeFile(manifestPath + ".tmp", yaml.dump(feed, { lineWidth: -1 }));
await rename(map + ".tmp", map);
await rename(manifestPath + ".tmp", manifestPath);
