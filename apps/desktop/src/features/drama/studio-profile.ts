import { isEpisodeDirectory, isProjectPath, type EpisodeSnapshot } from "./workspace";
import type { EpisodeView } from "./useDramaProject";
import { MAX_CANVAS_ZOOM, MIN_CANVAS_ZOOM } from "./oh-story/canvas-viewport";
import { createPendingJob, type ProductionJob, type CanvasPoint } from "./oh-story/production-runtime";
import { versionsForShot, versionsForAssetEntry } from "./oh-story/media";
import { deduplicateEpisodeAssets } from "./oh-story/drama-production";

const prefix = "starai.drama.v1:";
const maxEntry = 128 * 1024;
const maxTotal = 1024 * 1024;
const maxEntries = 160;
const sections = ["overview", "shots", "assets", "canvas", "sequence", "tasks"] as const;
const decisions = ["sequence", "selections", "references", "canvas"] as const;
const sessionFields = ["section", "selectedId", "viewport", "jobs"] as const;
type Field = (typeof decisions)[number] | (typeof sessionFields)[number];
type StoragePort = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function list(value: unknown) { return Array.isArray(value) ? (value as unknown[]).slice(0, 500) : []; }
function target(value: unknown): value is string { return typeof value === "string" && /^[A-Z0-9-]{1,128}$/.test(value); }
function coordinate(value: unknown): value is number { return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e6; }
function point(value: unknown): CanvasPoint | undefined {
  const { x, y } = record(value);
  return coordinate(x) && coordinate(y) ? { x, y } : undefined;
}
function file(value: unknown, dir: string): value is string {
  return typeof value === "string" && value.startsWith(`${dir}/`) && isProjectPath(value)
    && /\.(?:png|webp|jpe?g|gif|avif|mov|mp4|webm|m4v|mp3|wav|m4a|aac|ogg|flac|opus)$/i.test(value);
}

function jobData(value: unknown, dir: string) {
  const { id, kind, targetIds, targetId, status } = record(value);
  if (typeof id !== "string" || !/^[a-z0-9-]{1,64}$/.test(id)
    || !(kind === "image" || kind === "video" || kind === "audio" || kind === "composition")) return;
  const ids = targetIds ?? [targetId];
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || new Set(ids).size !== ids.length) return;
  if (kind === "composition" ? (ids.length !== 1 || ids[0] !== dir) : !ids.every(target)) return;
  return { id, kind, targetIds: ids as string[], status: status === "failed" || status === "canceled" ? status
    : status === "pending" || status === "running" ? "pending" : "dispatched_unknown" } as const;
}

// Explicit allowlist in both directions. Never serialize a store, a document, a task prompt or a preview URL.
function project(field: Field, value: unknown, dir: string, snapshot?: EpisodeSnapshot): unknown {
  const validId = (v: unknown): v is string => target(v) && (!snapshot || snapshot.production.targets.has(v));
  switch (field) {
    case "section": return sections.find(section => section === value) ?? "overview";
    case "selectedId": return validId(value) ? value : undefined;
    case "viewport": {
      const bounds = point(value);
      const { zoom } = record(value);
      return bounds && coordinate(zoom) && zoom >= MIN_CANVAS_ZOOM && zoom <= MAX_CANVAS_ZOOM ? { ...bounds, zoom } : undefined;
    }
    case "jobs": return list(value).slice(-40).flatMap<ProductionJob | NonNullable<ReturnType<typeof jobData>>>(entry => {
      const job = jobData(entry, dir);
      if (!job) return [];
      if (!snapshot) return [job];
      if (job.kind !== "composition" && !job.targetIds.some(validId)) return [];
      const outputPath = job.kind === "composition" ? `${dir}/制作成果/成片/成片-${job.id}.mp4` : undefined;
      const restored: ProductionJob = { ...createPendingJob({ id: job.id, kind: job.kind, prompt: "", targetId: job.targetIds[0]!,
        expectedOutputs: job.targetIds.length, outputPath }), ...job };
      return [restored];
    });
    case "sequence": {
      const seen = new Set<string>();
      return list(value).flatMap(entry => {
        const { shotId, sourceVersionId } = record(entry);
        if (!validId(shotId) || !shotId.startsWith("SHOT-") || seen.has(shotId)) return [];
        seen.add(shotId);
        // Keep a missing explicit source unresolved. Never silently substitute another take for a cut.
        return [{ shotId, ...(file(sourceVersionId, dir) ? { sourceVersionId } : {}) }];
      });
    }
    case "canvas": {
      const result: Record<string, CanvasPoint> = {};
      for (const [id, p] of Object.entries(record(value)).slice(0, 500)) {
        const position = point(p);
        if (validId(id) && position) result[id] = position;
      }
      return result;
    }
    case "references": {
      const images = snapshot && new Set(snapshot.versions.filter(v => v.kind === "image").map(v => v.id));
      const result: Record<string, string[]> = {};
      for (const [id, refs] of Object.entries(record(value)).slice(0, 500)) {
        if (!validId(id)) continue;
        const files = list(refs).filter((v): v is string => file(v, dir) && (!images || images.has(v)));
        if (files.length) result[id] = [...new Set(files)];
      }
      return result;
    }
    case "selections": {
      const result: Record<string, string> = {};
      const assets = snapshot && deduplicateEpisodeAssets(snapshot.production);
      for (const [id, path] of Object.entries(record(value)).slice(0, 500)) {
        if (!validId(id) || !file(path, dir)) continue;
        if (snapshot) {
          const shot = snapshot.production.shots.find(s => s.id === id);
          const asset = assets?.find(a => a.asset.id === id);
          const versions = shot ? versionsForShot(shot, snapshot.versions) : asset ? versionsForAssetEntry(asset, snapshot.versions)
            : snapshot.versions.filter(v => v.targetId === id);
          if (!versions.some(v => v.id === path)) continue;
        }
        result[id] = path;
      }
      return result;
    }
  }
}

/** Store each field separately so browsing another session never writes stale editorial decisions. */
export function studioProfile(owner: string, provided?: StoragePort) {
  const [sessionId, path, branch] = JSON.parse(owner) as [string, string, string | null];
  const key = (field: Field | "directory", directory = "") => prefix + JSON.stringify([path, branch, directory,
    decisions.some(name => name === field) ? null : sessionId, field]);
  const storage = () => provided ?? window.localStorage;
  const indexKey = `${prefix}index`;
  function read(id: string): unknown {
    try {
      const raw = storage().getItem(id);
      return raw && raw.length <= maxEntry ? JSON.parse(raw) : undefined;
    } catch { return undefined; }
  }
  function write(id: string, data: unknown) {
    try {
      const db = storage();
      const raw = JSON.stringify(data ?? null);
      if (raw.length > maxEntry || id.length > 4096) return false;
      if (db.getItem(id) === raw) return true;
      const index = list(read(indexKey)).map(record).filter(entry => typeof entry.key === "string" && entry.key.startsWith(`${prefix}[`)
        && entry.key !== id && entry.key.length <= 4096 && coordinate(entry.size) && entry.size >= 0)
        .map(entry => ({ key: String(entry.key), size: Number(entry.size) }));
      index.push({ key: id, size: raw.length });
      let total = index.reduce((sum, item) => sum + item.size, 0);
      while (index.length > maxEntries || total > maxTotal) {
        const oldest = index.shift()!;
        db.removeItem(oldest.key);
        total -= oldest.size;
      }
      db.setItem(id, raw);
      db.setItem(indexKey, JSON.stringify(index));
      return true;
    } catch { return false; }
  }
  return {
    lastEpisode() {
      const dir = read(key("directory"));
      return typeof dir === "string" && isEpisodeDirectory(dir) ? dir : "";
    },
    choose(dir: string) { return isEpisodeDirectory(dir) && write(key("directory"), dir); },
    restore(snapshot: EpisodeSnapshot): Partial<EpisodeView> {
      const dir = snapshot.directory;
      if (!isEpisodeDirectory(dir)) return {};
      return Object.fromEntries([...decisions, ...sessionFields].flatMap(field => {
        const raw = read(key(field, dir));
        return raw === undefined ? [] : [[field, project(field, raw, dir, snapshot)]];
      }));
    },
    save(dir: string, next: Partial<EpisodeView>, previous: Partial<EpisodeView>) {
      if (!isEpisodeDirectory(dir)) return false;
      let ok = true;
      for (const field of [...decisions, ...sessionFields]) {
        if (Object.hasOwn(next, field) && next[field] !== previous[field]) {
          if (!write(key(field, dir), project(field, next[field], dir))) ok = false;
        }
      }
      return ok;
    },
  };
}
