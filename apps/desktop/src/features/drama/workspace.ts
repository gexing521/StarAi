import type { FsEntry, FsReadResult } from "@pi-desktop/shared";
import { parseEpisodeProduction, productionKnownTargets, type DramaEpisodeProduction } from "./oh-story/drama-production";
import { mediaTargetFromPath, type ProductionMediaVersion } from "./oh-story/production-runtime";

const documents = new Set(["剧本.md", "视觉设定.md", "分镜.md", "图片提示词.md", "视频提示词.md", "剪辑单.md"]);
const maxDocumentBytes = 512 * 1024;
const maxEpisodes = 100;
const maxMediaDirectories = 48;
const maxMediaFiles = 500;

function safePart(part: string) {
  return part.length > 0 && part.length <= 255 && part.trim() === part && !part.startsWith(".")
    && !/[\u0000-\u001f\u007f\\/:*?"<>|]/u.test(part);
}

export function isProjectPath(path: string) {
  return path.length < 2048 && path.split("/").every(safePart);
}

export function isEpisodeDirectory(path: string) {
  return isProjectPath(path) && /^(?:剧集\/[^/]+|EP\d+[^/]*)$/iu.test(path);
}

export function episodeDirectories(files: readonly string[]) {
  const dirs = new Set<string>();
  for (const path of files) {
    const index = path.lastIndexOf("/");
    const dir = path.slice(0, index);
    if (index > 0 && isEpisodeDirectory(dir) && documents.has(path.slice(index + 1))) dirs.add(dir);
  }
  return [...dirs].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function mediaKind(path: string) {
  if (/\.(png|jpe?g|webp|gif|avif)$/iu.test(path)) return "image";
  if (/\.(mp4|mov|webm|m4v)$/iu.test(path)) return "video";
  if (/\.(mp3|wav|m4a|aac|ogg|flac|opus)$/iu.test(path)) return "audio";
  return undefined;
}

export function mediaVersions(production: DramaEpisodeProduction, paths: readonly string[]): ProductionMediaVersion[] {
  const directory = production.episodeDirectory;
  if (!isEpisodeDirectory(directory)) return [];
  const targets = productionKnownTargets(production);
  return [...new Set(paths)].flatMap(path => {
    if (!isProjectPath(path) || !path.startsWith(`${directory}/`)) return [];
    const kind = mediaKind(path);
    if (!kind) return [];
    const relative = path.slice(directory.length + 1);
    const targetId = mediaTargetFromPath(relative, targets) ?? `file:${relative}`;
    return [{ id: path, targetId, kind, path }];
  });
}

export interface EpisodeSnapshot {
  directory: string;
  documents: Record<string, string>;
  production: DramaEpisodeProduction;
  versions: ProductionMediaVersion[];
  truncated: boolean;
}

interface ProjectFiles {
  fsList(path: string, sessionId: string): Promise<{ entries: FsEntry[] }>;
  fsRead(path: string, mime: undefined, sessionId: string): Promise<FsReadResult>;
}

async function boundedMap<T, R>(items: T[], process: (item: T) => Promise<R>) {
  const results: R[] = [];
  let cursor = 0;
  const work = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await process(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(items.length, 4) }, work));
  return results;
}

/** Listing, reads and previews share Main's session/worktree containment checks. */
export function episodeReader(files: ProjectFiles, sessionId: string, signal: AbortSignal) {
  if (!sessionId) throw new Error("Missing session");
  async function list(dir: string) {
    signal.throwIfAborted();
    const { entries } = await files.fsList(dir, sessionId);
    signal.throwIfAborted();
    return entries.filter(entry => safePart(entry.name));
  }

  async function discover() {
    const root = await list("");
    const children = root.some(entry => entry.kind === "dir" && entry.name === "剧集") ? await list("剧集") : [];
    const candidates = [
      ...children.filter(entry => entry.kind === "dir").map(entry => `剧集/${entry.name}`),
      ...root.filter(entry => entry.kind === "dir" && isEpisodeDirectory(entry.name)).map(entry => entry.name),
    ];
    const matches = await boundedMap(candidates.slice(0, maxEpisodes), async dir => {
      const entries = await list(dir);
      return entries.filter(entry => entry.kind === "file" && documents.has(entry.name)).map(entry => `${dir}/${entry.name}`);
    });
    return { directories: episodeDirectories(matches.flat()), truncated: candidates.length > maxEpisodes };
  }

  async function read(directory: string): Promise<EpisodeSnapshot> {
    if (!isEpisodeDirectory(directory)) throw new Error("Invalid episode directory");
    const entries = await list(directory);
    const md = entries.filter(entry => entry.kind === "file" && documents.has(entry.name));
    if (!md.length) throw new Error("Episode is unavailable");
    const pairs = await boundedMap(md, async entry => {
      signal.throwIfAborted();
      if (entry.size > maxDocumentBytes) throw new RangeError("Episode document too large");
      const path = `${directory}/${entry.name}`;
      const result = await files.fsRead(path, undefined, sessionId);
      signal.throwIfAborted();
      if (result.size > maxDocumentBytes || result.kind === "tooLarge") throw new RangeError("Episode document too large");
      if (result.kind !== "text" || result.content === undefined) throw new Error("Episode document unreadable");
      if ((result.content.match(/^##\s/gmu)?.length ?? 0) > 500) throw new RangeError("Too many episode entries");
      return [path, result.content] as const;
    });
    const docs = Object.fromEntries(pairs);
    const media: string[] = [];
    const pending: string[] = [];
    let truncated = false;
    const collect = (dir: string, items: FsEntry[]) => {
      for (const entry of items) {
        const path = `${dir}/${entry.name}`;
        if (entry.kind === "dir") {
          if (dir === directory && !["制作成果", "素材", "媒体"].includes(entry.name)) continue;
          if (pending.length < maxMediaDirectories && path.split("/").length <= 7) pending.push(path);
          else truncated = true;
        } else if (entry.size > 0 && mediaKind(path)) {
          if (media.length < maxMediaFiles) media.push(path);
          else truncated = true;
        }
      }
    };
    collect(directory, entries);
    for (let index = 0; index < pending.length;) {
      const batch = pending.slice(index, index + 4);
      index += batch.length;
      const pages = await boundedMap(batch, list);
      pages.forEach((page, i) => collect(batch[i]!, page));
    }
    signal.throwIfAborted();
    const production = parseEpisodeProduction(docs, directory);
    const versions = mediaVersions(production, media.sort());
    return { directory, documents: docs, production, versions, truncated };
  }
  return { discover, read };
}
