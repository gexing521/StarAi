// Adapted from zenstory-ai/oh-story-dsh@30ed909 (MIT). See LICENSE.
import i18n from "i18next";
import { parseCutList } from "./screenplay";
import { targetDisplayName, type DramaEpisodeProduction } from "./drama-production";
import type { ProductionSequenceItem } from "./production-runtime";

export function formatAudioTrackLabel(raw: string): string {
  const trimmed = raw.trim();
  // Only localize the standalone cut-list directive, never the creator's description.
  if (trimmed === "保留原声") return i18n.t("dramaBoards.keepOriginalAudio") ?? trimmed;
  const unwrapped = trimmed.replace(/^保留原声\s*[（(](.+)[）)]$/u, "$1").trim();
  return unwrapped === "" ? trimmed : unwrapped;
}

export function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  return `${String(Math.floor(safe / 60))}:${String(safe % 60).padStart(2, "0")}`;
}

export interface SequenceTimelineCut {
  readonly id: string;
  readonly index: number;
  readonly label: string;
  readonly title: string;
  readonly startSeconds: number;
  readonly durationSeconds: number;
  readonly sourceId?: string | undefined;
  readonly shotIds: readonly string[];
  readonly sound?: string | undefined;
}

export interface SequenceTimelineSubtitle {
  readonly id: string;
  readonly cutIndex: number;
  readonly startSeconds: number;
  readonly endSeconds: number;
  readonly text: string;
}

export interface SequenceTimelineAudio {
  readonly id: string;
  readonly kind: "sfx" | "voice" | "bgm" | "sound";
  readonly startSeconds: number;
  readonly endSeconds: number;
  readonly label: string;
}

export interface SequenceTimelineModel {
  readonly source: "cutlist" | "sequence";
  readonly totalSeconds: number;
  readonly cuts: readonly SequenceTimelineCut[];
  readonly subtitles: readonly SequenceTimelineSubtitle[];
  readonly audioCues: readonly SequenceTimelineAudio[];
}

export function buildSequenceTimeline(
  production: DramaEpisodeProduction | undefined,
  sequence: readonly ProductionSequenceItem[],
  documents: Readonly<Record<string, string>> | undefined,
  episodeDirectory?: string
): SequenceTimelineModel {
  const resolvedEpisode = episodeDirectory ?? production?.episodeDirectory;
  const cutListPath = resolvedEpisode === undefined ? undefined : `${resolvedEpisode}/剪辑单.md`;
  const cutListContent = cutListPath === undefined ? undefined : documents?.[cutListPath];
  const cutList = cutListPath !== undefined && cutListContent !== undefined
    ? parseCutList(cutListPath, cutListContent)
    : undefined;

  const groupMembers = new Map<string, readonly string[]>(
    (production?.groups ?? []).map((group) => [group.id, group.memberShotIds] as const)
  );
  const motionShots = new Map<string, string>(
    (production?.motions ?? []).flatMap((motion) => motion.shotId === undefined ? [] : [[motion.id, motion.shotId] as const])
  );

  if (cutList !== undefined && cutList.cuts.length > 0) {
    const cuts: SequenceTimelineCut[] = cutList.cuts.map((cut) => {
      let shotIds: readonly string[] = [];
      if (cut.sourceId !== undefined) {
        if (cut.sourceId.startsWith("GROUP-")) shotIds = groupMembers.get(cut.sourceId) ?? [];
        else if (cut.sourceId.startsWith("MOTION-")) {
          const shotId = motionShots.get(cut.sourceId);
          shotIds = shotId === undefined ? [] : [shotId];
        } else if (cut.sourceId.startsWith("SHOT-")) {
          shotIds = [cut.sourceId];
        }
      }
      return {
        id: cut.id,
        index: cut.index,
        label: cut.label,
        title: cut.title,
        startSeconds: cut.startSeconds,
        durationSeconds: cut.durationSeconds,
        sourceId: cut.sourceId,
        shotIds,
        sound: cut.sound
      };
    });
    const subtitles: SequenceTimelineSubtitle[] = cutList.cuts.flatMap((cut, cutIdx) =>
      cut.subtitles.map((sub, subIdx) => ({
        id: `${cut.id}-sub-${String(subIdx)}`,
        cutIndex: cutIdx,
        startSeconds: sub.startSeconds,
        endSeconds: sub.endSeconds,
        text: sub.text
      }))
    );
    const audioCues: SequenceTimelineAudio[] = [];
    for (const cut of cutList.cuts) {
      if (cut.sound !== undefined && cut.sound !== "" && !/^(?:无|静音)$/u.test(cut.sound)) {
        audioCues.push({
          id: `${cut.id}-sound`,
          kind: "sound",
          startSeconds: cut.startSeconds,
          endSeconds: cut.startSeconds + cut.durationSeconds,
          label: formatAudioTrackLabel(cut.sound)
        });
      }
      for (const [cueIdx, cue] of cut.audioCues.entries()) {
        audioCues.push({
          id: `${cut.id}-cue-${String(cueIdx)}`,
          kind: cue.kind,
          startSeconds: cue.startSeconds,
          endSeconds: cue.endSeconds ?? Math.min(cutList.totalSeconds, cue.startSeconds + 1.5),
          label: cue.label
        });
      }
    }
    for (const item of production?.music ?? []) {
      audioCues.push({
        id: `music-${item.id}`,
        kind: "bgm",
        startSeconds: 0,
        endSeconds: cutList.totalSeconds,
        label: item.title
      });
    }
    return {
      source: "cutlist",
      totalSeconds: cutList.totalSeconds,
      cuts,
      subtitles,
      audioCues
    };
  }

  const shotById = new Map((production?.shots ?? []).map((shot) => [shot.id, shot] as const));
  let cursor = 0;
  const cuts: SequenceTimelineCut[] = sequence.map((item, idx) => {
    const shot = shotById.get(item.shotId);
    const durationSeconds = shot?.durationSeconds ?? 4;
    const cut: SequenceTimelineCut = {
      id: item.shotId,
      index: idx + 1,
      label: String(idx + 1).padStart(2, "0"),
      title: targetDisplayName(production, item.shotId),
      startSeconds: cursor,
      durationSeconds,
      sourceId: item.shotId,
      shotIds: [item.shotId]
    };
    cursor += durationSeconds;
    return cut;
  });

  const cutByShot = new Map(cuts.map((cut) => [cut.id, cut] as const));
  const audioCues: SequenceTimelineAudio[] = (production?.music ?? []).map((item) => {
    const mentionedShots = (item.range?.match(/SHOT-[A-Z0-9-]+/giu) ?? []).map((id) => id.toLocaleUpperCase());
    const matchedCuts = mentionedShots
      .map((id) => cutByShot.get(id))
      .filter((cut): cut is SequenceTimelineCut => cut !== undefined);
    const startSeconds = matchedCuts.length > 0
      ? Math.min(...matchedCuts.map((cut) => cut.startSeconds))
      : 0;
    const endSeconds = matchedCuts.length > 0
      ? Math.max(...matchedCuts.map((cut) => cut.startSeconds + cut.durationSeconds))
      : cursor;
    return {
      id: `music-${item.id}`,
      kind: "bgm",
      startSeconds,
      endSeconds: Math.max(endSeconds, startSeconds + 1),
      label: item.title
    };
  });

  return {
    source: "sequence",
    totalSeconds: cursor,
    cuts,
    subtitles: [],
    audioCues
  };
}
