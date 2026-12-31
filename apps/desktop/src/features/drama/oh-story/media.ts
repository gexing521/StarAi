// Adapted from zenstory-ai/oh-story-dsh@30ed909 (MIT). See LICENSE.
import { targetDisplayName, type DramaEpisodeProduction, type DramaShot, type EpisodeAssetEntry } from "./drama-production";
import { mediaBelongsToEpisode, type ProductionMediaVersion, type ProductionSequenceItem } from "./production-runtime";
export type DramaMediaVersion = ProductionMediaVersion;
const AUDIO_FILE_PATTERN = /\.(?:mp3|wav|m4a|aac|ogg|flac|opus)$/iu;
export function isAudioMediaVersion(version: DramaMediaVersion): boolean {
  return version.kind === "audio" || (version.path !== undefined && AUDIO_FILE_PATTERN.test(version.path));
}

export const ASSEMBLED_CUT_PATH = "制作成果/成片/成片.mp4";
export const INTERACTIVE_CARD_DESCENDANTS = "button, a, input, select, textarea, summary, video, audio";

export function isVisualMediaVersion(version: DramaMediaVersion): version is ProductionMediaVersion {
  return !isAudioMediaVersion(version) && (version.kind === "image" || version.kind === "video");
}

export function effectiveMediaKind(version: DramaMediaVersion): "image" | "video" | "audio" {
  if (isAudioMediaVersion(version)) return "audio";
  return version.kind === "image" ? "image" : "video";
}

export function deduplicateVersions<T extends { readonly id: string }>(versions: readonly T[]): T[] {
  const seen = new Set<string>();
  return versions.filter((version) => {
    if (seen.has(version.id)) return false;
    seen.add(version.id);
    return true;
  });
}

export function versionsForAssetEntry(entry: EpisodeAssetEntry, versions: readonly DramaMediaVersion[]): DramaMediaVersion[] {
  const ids = new Set<string>([entry.asset.id]);
  if (entry.kind === "prompt" && entry.visual !== undefined) ids.add(entry.visual.id);
  return deduplicateVersions(versions.filter((version) => ids.has(version.targetId)));
}

export function versionsForShot(shot: DramaShot, versions: readonly DramaMediaVersion[]): DramaMediaVersion[] {
  return deduplicateVersions(versions.filter((version) => (
    version.targetId === shot.id
    || (shot.group !== undefined && version.targetId === shot.group.id)
    || (shot.motion !== undefined && version.targetId === shot.motion.id)
  )));
}

export function selectShotVersion(
  shot: DramaShot,
  versions: readonly DramaMediaVersion[],
  selections: Readonly<Record<string, string>>,
  kind: "image" | "video"
): ProductionMediaVersion | undefined {
  const candidates = versionsForShot(shot, versions).filter((version): version is ProductionMediaVersion => isVisualMediaVersion(version) && version.kind === kind);
  const explicit = selections[shot.id]
    ?? (shot.group === undefined ? undefined : selections[shot.group.id])
    ?? (shot.motion === undefined ? undefined : selections[shot.motion.id]);
  return candidates.find((version) => version.id === explicit) ?? candidates.at(-1);
}

export function isSharedGroupVideo(shot: DramaShot, version: ProductionMediaVersion | undefined): boolean {
  if (version === undefined || version.kind !== "video") return false;
  if (version.targetId.startsWith("GROUP-")) return true;
  return shot.group !== undefined && version.path?.toLocaleUpperCase().includes(shot.group.id) === true;
}

/**
 * Pick the main preview for a shot card so it always stays in sync with VersionStrip:
 * explicit shot selections win; otherwise a shared multi-shot GROUP-* video yields to the
 * shot's own keyframe image so sibling shots stay visually distinct at a glance.
 */
export function selectShotCardPreview(
  shot: DramaShot,
  versions: readonly DramaMediaVersion[],
  selections: Readonly<Record<string, string>>,
  selectedImage: ProductionMediaVersion | undefined,
  selectedVideo: ProductionMediaVersion | undefined
): ProductionMediaVersion | undefined {
  const explicitId = selections[shot.id];
  if (explicitId !== undefined) {
    const explicit = versions.find((version): version is ProductionMediaVersion => isVisualMediaVersion(version) && version.id === explicitId);
    if (explicit !== undefined) return explicit;
  }
  if (isSharedGroupVideo(shot, selectedVideo) && selectedImage !== undefined) {
    return selectedImage;
  }
  return selectedVideo ?? selectedImage;
}

export function cleanAssetDescription(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const lines = raw.split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^[-*•]\s*(?:\*\*|__)?(?:ID|资产\s*ID)(?:\*\*|__)?\s*[：:]/iu.test(line));
  const first = lines[0];
  if (first === undefined) return undefined;
  const cleaned = first
    .replace(/^\s*(?:[-*•]+|\d+\.)\s+/u, "")
    .replace(/\*\*([^*]+)\*\*/gu, "$1")
    .replace(/__([^_]+)__/gu, "$1")
    .replace(/^(?:外观特征|外观|视觉特征|核心特征|特征|描述|说明|用途)[：:]\s*/u, "")
    .trim();
  return cleaned === "" ? undefined : cleaned;
}

export function mediaLibraryDisplayName(production: DramaEpisodeProduction, version: DramaMediaVersion): string {
  const resolved = targetDisplayName(production, version.targetId);
  if (resolved !== version.targetId) return resolved;
  const fileName = version.path?.split("/").at(-1)?.trim();
  return fileName !== undefined && fileName !== "" ? fileName : version.targetId;
}

/** Expand GROUP-* and MOTION-* video versions onto their member shots so sequence reconciliation and composition recognise multi-shot outputs. */
export function expandVisualVersionsForShots(
  production: DramaEpisodeProduction,
  versions: readonly DramaMediaVersion[]
): ProductionMediaVersion[] {
  const visuals = versions.filter(isVisualMediaVersion);
  const groupMembers = new Map<string, readonly string[]>(
    production.groups.map((group) => [group.id, group.memberShotIds] as const)
  );
  const motionShots = new Map<string, string>(
    production.motions.flatMap((motion) => motion.shotId === undefined ? [] : [[motion.id, motion.shotId] as const])
  );
  const seen = new Set(visuals.map((version) => `${version.id}::${version.targetId}`));
  const expanded: ProductionMediaVersion[] = [...visuals];
  for (const version of visuals) {
    if (version.kind !== "video") continue;
    const motionShot = motionShots.get(version.targetId);
    if (motionShot !== undefined) {
      const key = `${version.id}::${motionShot}`;
      if (!seen.has(key)) {
        seen.add(key);
        expanded.push({ ...version, targetId: motionShot });
      }
    }
    const members = groupMembers.get(version.targetId);
    if (members === undefined) continue;
    for (const shotId of members) {
      const key = `${version.id}::${shotId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      expanded.push({ ...version, targetId: shotId });
    }
  }
  return expanded;
}

export function findAssembledCut(
  versions: readonly DramaMediaVersion[],
  libraryVersions: readonly DramaMediaVersion[] | undefined,
  episodeDirectory: string | undefined
): DramaMediaVersion | undefined {
  if (episodeDirectory === undefined) return undefined;
  const exactPath = `${episodeDirectory}/${ASSEMBLED_CUT_PATH}`;
  const editDirPrefix = `${episodeDirectory}/制作成果/成片/`;
  const all = [...(libraryVersions ?? []), ...versions].filter((version) => !isAudioMediaVersion(version) && version.kind === "video");
  const exact = all.findLast((version) => version.path === exactPath);
  return all.findLast((version) => {
    if (version.path === undefined || !mediaBelongsToEpisode(version.path, episodeDirectory)) return false;
    if (version.path.startsWith(editDirPrefix)) {
      const remainder = version.path.slice(editDirPrefix.length);
      return !remainder.includes("/") && /\.mp4$/iu.test(remainder);
    }
    return /(?:^|\/)成片-[^/]+\.mp4$/iu.test(version.path);
  }) ?? exact;
}

export function compositionSources(
  production: DramaEpisodeProduction,
  sequence: readonly ProductionSequenceItem[],
  versions: readonly DramaMediaVersion[]
) {
  const visualVersions = versions.filter(isVisualMediaVersion);
  const versionById = new Map(visualVersions.map((version) => [version.id, version]));
  const shotById = new Map(production.shots.map((shot) => [shot.id, shot]));
  return sequence.flatMap((item) => {
    const version = item.versionId === undefined ? undefined : versionById.get(item.versionId);
    const path = version?.path;
    if (version === undefined || path === undefined) return [];
    const shot = shotById.get(item.shotId);
    const sourceId = version.kind === "video"
      ? version.targetId.startsWith("GROUP-")
        ? version.targetId
        : shot?.group !== undefined && version.path?.toLocaleUpperCase().includes(shot.group.id) === true
          ? shot.group.id
          : shot?.motion?.id ?? item.shotId
      : version.targetId.startsWith("IMG-") ? version.targetId : item.shotId;
    return [{ shotId: item.shotId, sourceId, kind: version.kind, path, durationSeconds: shot?.durationSeconds }];
  });
}

export function productionCanvasAvailable(production: DramaEpisodeProduction, documents: Readonly<Record<string, string>> | undefined): boolean {
  const screenplay = documents?.[`${production.episodeDirectory}/剧本.md`]?.trim();
  return production.shots.length + production.assets.length + production.visualAssets.length > 0 || (screenplay !== undefined && screenplay !== "");
}

export function batchProductionCandidates(
  production: DramaEpisodeProduction,
  kind: "image" | "video"
): Array<{ readonly id: string; readonly prompt: string }> {
  if (kind === "image") {
    return production.shots.flatMap((shot) => shot.keyframePrompt === undefined ? [] : [{ id: shot.id, prompt: shot.keyframePrompt }]);
  }
  const seen = new Set<string>();
  const items: Array<{ readonly id: string; readonly prompt: string }> = [];
  for (const shot of production.shots) {
    const candidate = shot.group?.prompt !== undefined
      ? { id: shot.group.id, prompt: shot.group.prompt }
      : shot.motion?.prompt !== undefined
        ? { id: shot.motion.id, prompt: shot.motion.prompt }
        : undefined;
    if (candidate === undefined || seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    items.push(candidate);
  }
  return items;
}
