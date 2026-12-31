// Adapted from zenstory-ai/oh-story-dsh@30ed909 (MIT). See LICENSE.
import type { DramaDocumentTarget, DramaEpisodeProduction, DramaProductionDiagnostic, DramaShot } from "./drama-production";
import { levelTwoSections } from "./markdown";

/** Resolve stable scene IDs once, including scenes not yet attached to a shot. */
export function screenplayTargets(path: string, content: string) {
  const scenes = new Map<string, DramaDocumentTarget>();
  for (const { heading, offset } of levelTwoSections(content)) {
    const id = heading.trim().split(/[\s·｜|]/u, 1)[0];
    if (id && !scenes.has(id.toUpperCase())) scenes.set(id.toUpperCase(), { path, id, offset });
  }
  return scenes;
}

export function sourceKeys(shot: DramaShot): readonly string[] {
  if (shot.sceneIds.length > 0) return shot.sceneIds;
  return shot.source === undefined ? [] : [shot.source];
}

type Projection = Pick<DramaEpisodeProduction, "episodeDirectory" | "shots" | "assets" | "visualAssets" | "motions" | "groups" | "music">;

export function validateProductionProtocol(input: Projection & {
  documents: Readonly<Record<string, string>>;
  scenes: ReadonlyMap<string, DramaDocumentTarget>;
}): DramaProductionDiagnostic[] {
  const diagnostics: DramaProductionDiagnostic[] = [];
  const add = (item: Pick<DramaDocumentTarget, "path" | "offset"> & { id?: string }, code: string,
    severity: "warning" | "error" = "error", reference?: string) => {
    const { path, offset, id: targetId } = item;
    const line = (input.documents[path] ?? "").slice(0, offset).split("\n").length;
    diagnostics.push({ severity, code, path, offset, targetId, line, reference });
  };
  const all = [...input.shots, ...input.assets, ...input.visualAssets, ...input.motions, ...input.groups, ...input.music];
  const byId = new Map<string, DramaDocumentTarget[]>();
  for (const item of all) byId.set(item.id, [...(byId.get(item.id) ?? []), item]);
  for (const items of byId.values()) {
    if (items.length > 1) for (const item of items) add(item, "duplicate_id");
  }
  for (const visual of input.visualAssets) {
    if (!visual.stableId && visual.declaredId !== undefined) add(visual, "invalid_visual_id", "warning", visual.declaredId);
  }
  for (const shot of input.shots) {
    for (const ref of shot.references) {
      if (!ref.startsWith("REF-") && !byId.has(ref)) add(shot, "unknown_reference", "warning", ref);
    }
    for (const id of sourceKeys(shot)) {
      if (!input.scenes.has(id.toUpperCase())) add(shot, "unknown_source", "warning", id);
    }
  }
  const shots = new Set(input.shots.map(item => item.id));
  const motions = new Map<string, DramaDocumentTarget[]>();
  for (const motion of input.motions) {
    if (!motion.shotId) {
      add(motion, "motion_without_shot", "warning");
      continue;
    }
    if (!shots.has(motion.shotId)) add(motion, "unknown_motion_shot", "error", motion.shotId);
    motions.set(motion.shotId, [...(motions.get(motion.shotId) ?? []), motion]);
  }
  for (const [id, items] of motions) {
    if (items.length > 1) for (const item of items) add(item, "multiple_motions", "error", id);
  }
  const parsed = new Set(all.map(item => `${item.path}:${item.offset}`));
  for (const [name, prefixes] of [
    ["分镜.md", ["SHOT"]], ["图片提示词.md", ["IMG"]], ["视频提示词.md", ["MOTION", "GROUP", "MUSIC"]],
  ] as const) {
    const path = `${input.episodeDirectory}/${name}`;
    for (const { heading, offset } of levelTwoSections(input.documents[path] ?? "")) {
      if (!parsed.has(`${path}:${offset}`) && prefixes.some(prefix => heading.trim().toUpperCase().startsWith(prefix))) {
        add({ path, offset }, "malformed_heading", "error", heading);
      }
    }
  }
  return diagnostics.sort((a, b) => a.path.localeCompare(b.path) || a.offset - b.offset || a.code.localeCompare(b.code));
}
