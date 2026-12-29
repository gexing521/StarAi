// Adapted from zenstory-ai/oh-story-dsh@30ed909 (MIT). See LICENSE.
export type ProductionJobKind = "image" | "video" | "audio" | "composition";
export type ProductionJobStatus = "awaiting_confirmation" | "pending" | "running" | "dispatched_unknown" | "succeeded" | "failed" | "canceled";

export interface ProductionMediaVersion {
  readonly id: string;
  readonly targetId: string;
  readonly kind: "image" | "video" | "audio";
  /** Workspace-relative path when the result is owned by the StarAI FileSystem. */
  readonly path?: string | undefined;
}

export interface ProductionJob {
  readonly id: string;
  readonly targetId: string;
  readonly kind: ProductionJobKind;
  readonly status: ProductionJobStatus;
  readonly progress: number;
  readonly prompt: string;
  readonly error?: string | undefined;
  readonly targetIds?: readonly string[];
  readonly expectedOutputs: number;
  readonly completedOutputs: number;

  readonly outputPath?: string | undefined;
  /** Versions already at `outputPath` when the job was dispatched, so an earlier cut never completes it. */
  readonly supersededOutputIds?: readonly string[] | undefined;
}

export interface ProductionSequenceItem {
  readonly shotId: string;
  /** Creator-chosen source for this cut; absent keeps automatic video-first resolution. */
  readonly sourceVersionId?: string | undefined;
  /** Resolved source used for preview and composition; recomputed as media changes. */
  readonly versionId?: string | undefined;
}

export interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}

export interface ProductionQueueEntry {
  readonly id: string;
  readonly preview: string;
}

export function createPendingJob(input: {
  readonly id: string;
  readonly targetId: string;
  readonly kind: ProductionJobKind;
  readonly prompt: string;
  readonly expectedOutputs?: number | undefined;
  readonly outputPath?: string | undefined;
  readonly supersededOutputIds?: readonly string[] | undefined;
}): ProductionJob {
  return {
    id: input.id,
    targetId: input.targetId,
    kind: input.kind,
    status: "pending",
    progress: 0,
    prompt: input.prompt,
    expectedOutputs: Math.max(1, Math.floor(input.expectedOutputs ?? 1)),
    completedOutputs: 0,
    outputPath: input.outputPath,
    supersededOutputIds: input.supersededOutputIds
  };
}

export function selectedVersionForTarget(
  targetId: string,
  versions: readonly ProductionMediaVersion[],
  selections: Readonly<Record<string, string>>,
  kind?: ProductionMediaVersion["kind"]
): ProductionMediaVersion | undefined {
  const candidates = versions.filter((version) => version.targetId === targetId && (kind === undefined || version.kind === kind));
  return candidates.find((version) => version.id === selections[targetId]) ?? candidates.at(-1);
}

/**
 * Upstream's edit stage owns what it writes under 制作成果/成片/ — the cut, its segments, and clips
 * normalised into 成片/规格统一/ — so none of it is a new version of a shot or asset, even when a
 * filename carries that shot's or MOTION's ID.
 */
const EDIT_OUTPUT_DIRECTORY = /(?:^|\/)制作成果\/成片\//u;

export function mediaTargetFromPath(path: string, knownTargets: readonly string[]): string | undefined {
  if (EDIT_OUTPUT_DIRECTORY.test(path)) return undefined;
  const upper = path.toLocaleUpperCase();
  const segments = upper.split("/");
  const filename = segments.at(-1) ?? "";
  // productionKnownTargets supplies longest IDs first; avoid sorting for each media file.
  return knownTargets.find((target) => {
    const canonical = target.toLocaleUpperCase();
    return segments.includes(canonical)
      || filename === canonical
      || filename.startsWith(`${canonical}.`)
      || filename.startsWith(`${canonical}-`);
  });
}

export function mediaVersionMatchesJob(version: ProductionMediaVersion, jobId: string): boolean {
  if (version.path === undefined || jobId.trim() === "") return false;
  const basename = version.path.split("/").at(-1) ?? "";
  return basename.slice(0, basename.lastIndexOf(".")) === `${version.targetId}-${jobId}`;
}

export function outputsForJob(job: ProductionJob, versions: readonly ProductionMediaVersion[]): ProductionMediaVersion[] {
  const matched = job.outputPath === undefined
    ? versions.filter((version) => version.kind === job.kind && (job.targetIds ?? [job.targetId]).includes(version.targetId) && mediaVersionMatchesJob(version, job.id))
    : (() => {
        const superseded = new Set(job.supersededOutputIds ?? []);
        return versions.filter((version) => version.path === job.outputPath && !superseded.has(version.id));
      })();
  const seen = new Set<string>();
  return matched.filter((version) => {
    if (seen.has(version.targetId)) return false;
    seen.add(version.targetId);
    return true;
  });
}
export function compositionInFlight(jobs: readonly ProductionJob[]): boolean {
  return jobs.some((job) => job.kind === "composition"
    && (job.status === "awaiting_confirmation" || job.status === "pending" || job.status === "running"));
}

export function referencesForTarget(
  targetId: string,
  production: {
    readonly shots: readonly {
      readonly id: string;
      readonly references: readonly string[];
      readonly motion?: { readonly id: string } | undefined;
      readonly group?: { readonly id: string } | undefined;
    }[];
    readonly motions?: readonly { readonly id: string; readonly shotId?: string | undefined }[] | undefined;
    readonly groups?: readonly { readonly id: string; readonly memberShotIds: readonly string[] }[] | undefined;
  },
  versions: readonly ProductionMediaVersion[],
  selections: Readonly<Record<string, string>>,
  libraryVersions: readonly ProductionMediaVersion[] = versions,
  manualReferences: Readonly<Record<string, readonly string[]>> = {}
): ProductionMediaVersion[] {
  const directShot = production.shots.find((item) => item.id === targetId);
  const group = production.groups?.find((item) => item.id === targetId);
  const motion = production.motions?.find((item) => item.id === targetId);
  const shots = directShot !== undefined
    ? [directShot]
    : group !== undefined
      ? production.shots.filter((item) => group.memberShotIds.includes(item.id) || item.group?.id === targetId)
      : motion?.shotId !== undefined
        ? production.shots.filter((item) => item.id === motion.shotId)
        : production.shots.filter((item) => item.group?.id === targetId || item.motion?.id === targetId);
  if (shots.length === 0) return [];
  const declaredIds = new Set(shots.flatMap((shot) => shot.references));
  const declared = [...declaredIds].flatMap((id) => {
    const version = selectedVersionForTarget(id, versions, selections, "image");
    return version === undefined ? [] : [version];
  });
  const manualKeys = new Set<string>([targetId, ...shots.map((shot) => shot.id)]);
  const manual = [...manualKeys].flatMap((key) => manualReferences[key] ?? []).flatMap((id) => {
    const version = libraryVersions.find((item) => item.id === id && item.kind === "image");
    return version === undefined ? [] : [version];
  });
  return [...new Map([...declared, ...manual].map((version) => [version.id, version])).values()];
}

export function mediaBelongsToEpisode(path: string | undefined, episodeDirectory: string): boolean {
  if (path === undefined) return true;
  if (path.startsWith(`${episodeDirectory}/`)) return true;
  const episodeName = episodeDirectory.split("/").at(-1);
  return episodeName !== undefined && path.startsWith(`交付/${episodeName}/`);
}

export function sequenceSourceEligible(shotId: string, version: ProductionMediaVersion): boolean {
  return version.kind === "video"
    ? version.targetId === shotId
    : version.kind === "image" && (version.targetId === shotId || version.targetId.startsWith("IMG-"));
}

export function queuedItemForJob(jobId: string, queue: readonly ProductionQueueEntry[]): ProductionQueueEntry | undefined {
  if (jobId.trim() === "") return undefined;
  const escaped = jobId.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  // Only a dispatch header identifies a queued job, never a path quoted in another prompt.
  const labelled = new RegExp(`^StarAI Drama / Job: ${escaped}(?:\\s|$)`, "u");
  return queue.find((item) => labelled.test(item.preview));
}

export function reconcileSequence(
  shotIds: readonly string[],
  current: readonly ProductionSequenceItem[],
  versions: readonly ProductionMediaVersion[],
  selections: Readonly<Record<string, string>>,
  episodeDirectory?: string
): ProductionSequenceItem[] {
  const scopedVersions = episodeDirectory === undefined
    ? versions
    : versions.filter((version) => mediaBelongsToEpisode(version.path, episodeDirectory));
  const shotSet = new Set(shotIds);
  const preserved = current.filter((item) => shotSet.has(item.shotId));
  const present = new Set(preserved.map((item) => item.shotId));
  const appended: ProductionSequenceItem[] = shotIds.filter((shotId) => !present.has(shotId)).map((shotId) => ({ shotId }));
  return [...preserved, ...appended].map((item) => {
    if (item.sourceVersionId !== undefined) {
      const explicit = scopedVersions.find((version) => version.id === item.sourceVersionId && sequenceSourceEligible(item.shotId, version));
      return { ...item, versionId: explicit?.id };
    }
    // A produced video remains the preferred cut source even when the version strip currently
    // points at its earlier keyframe. Static assembly is the fallback: use an explicitly selected
    // SHOT/IMG image first, otherwise the current shot's accepted keyframe. Never pull an image
    // from another target merely because it happened to arrive last.
    const video = selectedVersionForTarget(item.shotId, scopedVersions, selections, "video");
    const selectedImageId = selections[item.shotId];
    const selectedImage = selectedImageId === undefined ? undefined : scopedVersions.find((version) => (
      version.id === selectedImageId
      && version.kind === "image"
      && (version.targetId === item.shotId || version.targetId.startsWith("IMG-"))
    ));
    const shotImage = selectedVersionForTarget(item.shotId, scopedVersions, selections, "image");
    const preservedImage = scopedVersions.find((version) => (
      version.id === item.versionId && version.kind === "image" && version.targetId.startsWith("IMG-")
    ));
    const image = selectedImage ?? shotImage ?? preservedImage;
    return { shotId: item.shotId, versionId: video?.id ?? image?.id };
  });
}

export type SequenceIssue = { shotId: string; reason: "noVisual" | "sourceGone" | "unreadableSource" };

export function sequenceIssues(sequence: readonly ProductionSequenceItem[], versions: readonly ProductionMediaVersion[], episodeDirectory?: string): SequenceIssue[] {
  const versionById = new Map(versions
    .filter((version) => episodeDirectory === undefined || mediaBelongsToEpisode(version.path, episodeDirectory))
    .map((version) => [version.id, version]));
  const issues: SequenceIssue[] = [];
  for (const item of sequence) {
    const version = item.versionId === undefined ? undefined : versionById.get(item.versionId);
    if (version === undefined || (version.kind !== "video" && version.kind !== "image")) {
      issues.push({ shotId: item.shotId, reason: item.sourceVersionId ? "sourceGone" : "noVisual" });
    }
    else if (version.path === undefined) issues.push({ shotId: item.shotId, reason: "unreadableSource" });
  }
  return issues;
}

/** Acknowledgement is not a render result. Only matching artifacts can complete a request. */
export function reconcileProductionJobs(
  jobs: readonly ProductionJob[],
  queue: readonly ProductionQueueEntry[],
  sessionRunning: boolean,
  versions: readonly ProductionMediaVersion[],
): ProductionJob[] {
  return jobs.map(job => {
    if (job.status === "canceled" || job.status === "awaiting_confirmation") return job;
    const completedOutputs = outputsForJob(job, versions).length;
    const status = completedOutputs >= job.expectedOutputs ? "succeeded"
      : job.status === "failed" ? "failed"
      : queuedItemForJob(job.id, queue) ? "pending"
      : job.status === "dispatched_unknown" || job.status === "succeeded" || !sessionRunning ? "dispatched_unknown" : "running";
    if (job.status === status && completedOutputs === job.completedOutputs) return job;
    return { ...job, completedOutputs, status, progress: Math.round(100 * completedOutputs / job.expectedOutputs) };
  });
}

export function reorderSequence(sequence: readonly ProductionSequenceItem[], source: number, target: number): ProductionSequenceItem[] {
  if (!Number.isInteger(source) || !Number.isInteger(target)) return [...sequence];
  if (source < 0 || target < 0 || source >= sequence.length || target >= sequence.length || source === target) return [...sequence];
  const next = [...sequence];
  const [item] = next.splice(source, 1);
  if (item !== undefined) next.splice(target, 0, item);
  return next;
}
