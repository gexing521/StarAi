// Adapted from zenstory-ai/oh-story-dsh@30ed909 (MIT). See LICENSE.
import i18n from "i18next";
import { useTranslation } from "react-i18next";
import { Button, Select, TooltipButton } from "../../../components/ui";
import { useState, useMemo, useCallback, useRef } from "react";
import { type DramaEpisodeProduction, targetDisplayName } from "./drama-production";
import { parseEpisodeAspect } from "./screenplay";
import { compositionInFlight, mediaBelongsToEpisode, sequenceIssues, sequenceSourceEligible, reorderSequence, type ProductionMediaVersion, type ProductionSequenceItem } from "./production-runtime";
import type { SequenceIssue } from "./production-runtime";
import { INTERACTIVE_CARD_DESCENDANTS, findAssembledCut, isVisualMediaVersion, isSharedGroupVideo, selectShotVersion, versionsForShot, type DramaMediaVersion } from "./media";
import { buildSequenceTimeline, formatClock, type SequenceTimelineModel } from "./timeline";
import type { Props } from "./board-props";
import { MediaPreview, ProjectVideo } from "../Media";
/** Speaks a `sequenceIssues` line in the creator's terms: the row number and shot name instead of its id. */
export function sequenceIssueText(issue: SequenceIssue, sequence: readonly ProductionSequenceItem[], production: DramaEpisodeProduction | undefined): string {
  const { shotId } = issue;
  const index = sequence.findIndex(item => item.shotId === shotId);
  const reason = i18n.t(`dramaBoards.${issue.reason}`);
  return i18n.t("dramaBoards.shotIssue", {
    number: String(index + 1).padStart(2, "0"), name: targetDisplayName(production, shotId), reason
  }) ?? shotId;
}

export function SequenceBoard(props: Pick<Props, "jobs" | "sequence" | "versions" | "onSequenceChange"> & Partial<Pick<Props, "onSelect" | "onSectionChange">> & {
  readonly documents?: Readonly<Record<string, string>> | undefined;
  readonly libraryVersions?: readonly DramaMediaVersion[] | undefined;
  readonly selections?: Readonly<Record<string, string>> | undefined;
  readonly onOpenMedia?: ((path: string) => void) | undefined;
  readonly production?: DramaEpisodeProduction;
  readonly episodeDirectory?: string;
  readonly onCompose: () => void;
}) {
  const { t } = useTranslation();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [selectedCutIndex, setSelectedCutIndex] = useState<number | undefined>(undefined);

  const composing = compositionInFlight(props.jobs);
  const scopedVersions = props.versions.filter((version): version is ProductionMediaVersion => isVisualMediaVersion(version) && (props.episodeDirectory === undefined || mediaBelongsToEpisode(version.path, props.episodeDirectory)));
  const groupVideoIds = useMemo(
    () => new Set(scopedVersions.filter((version) => version.kind === "video" && version.targetId.startsWith("GROUP-")).map((version) => version.id)),
    [scopedVersions]
  );
  const assembledCut = findAssembledCut(props.versions, props.libraryVersions, props.episodeDirectory);
  const issues = sequenceIssues(props.sequence, scopedVersions, props.episodeDirectory).map((issue) => sequenceIssueText(issue, props.sequence, props.production));
  const versionById = new Map(scopedVersions.map((version) => [version.id, version]));

  const timeline = useMemo(
    () => buildSequenceTimeline(props.production, props.sequence, props.documents, props.episodeDirectory),
    [props.documents, props.episodeDirectory, props.production, props.sequence, i18n.language]
  );

  const totalDuration = timeline.totalSeconds > 0
    ? timeline.totalSeconds
    : videoDuration > 0 ? videoDuration : 0;

  const activeCutIndex = useMemo(() => {
    if (timeline.cuts.length === 0) return undefined;
    if (currentTime > 0) {
      const found = timeline.cuts.findIndex((cut) => currentTime >= cut.startSeconds && currentTime < cut.startSeconds + cut.durationSeconds);
      if (found >= 0) return found;
      if (currentTime >= totalDuration) return timeline.cuts.length - 1;
    }
    return selectedCutIndex;
  }, [currentTime, selectedCutIndex, timeline.cuts, totalDuration]);

  const activeCut = activeCutIndex === undefined ? undefined : timeline.cuts[activeCutIndex];
  const activeShotIds = useMemo(() => new Set(activeCut?.shotIds ?? []), [activeCut]);

  const seekTimeline = useCallback((targetSeconds: number, cutIdx?: number) => {
    const clamped = Math.max(0, totalDuration > 0 ? Math.min(totalDuration, targetSeconds) : targetSeconds);
    setCurrentTime(clamped);
    if (cutIdx !== undefined) setSelectedCutIndex(cutIdx);
    const video = videoRef.current;
    if (video !== null) {
      const videoTarget = Number.isFinite(video.duration) && video.duration > 0
        ? Math.min(video.duration, clamped)
        : clamped;
      video.currentTime = videoTarget;
    }
  }, [totalDuration]);

  const move = (index: number, delta: number) => {
    const source = props.sequence[index];
    const target = props.sequence[index + delta];
    if (source !== undefined && target !== undefined) props.onSequenceChange(reorderSequence(props.sequence, index, index + delta));
  };
  const chooseSource = (shotId: string, sourceVersionId: string) => {
    props.onSequenceChange(props.sequence.map((item) => item.shotId !== shotId
      ? item
      : sourceVersionId === "" ? { shotId: item.shotId, versionId: item.versionId } : { ...item, sourceVersionId, versionId: sourceVersionId }));
  };

  const shotById = useMemo(
    () => new Map((props.production?.shots ?? []).map((shot) => [shot.id, shot] as const)),
    [props.production?.shots]
  );
  const aspect = parseEpisodeAspect(props.documents, props.episodeDirectory ?? props.production?.episodeDirectory ?? "");

  const timelineWidget = timeline.cuts.length > 0 && totalDuration > 0
    ? <SequenceTimeline
        timeline={timeline}
        totalDuration={totalDuration}
        currentTime={currentTime}
        activeCutIndex={activeCutIndex}
        onSeek={seekTimeline}
      />
    : null;

  const composeBlocker = composing ? t("dramaBoards.composing")
    : props.sequence.length < 2 ? t("dramaBoards.needTwoShots") : undefined;
  const summary = props.sequence.length === 0 ? t("dramaBoards.noShots")
    : composeBlocker ?? (issues.length === 0 ? t("dramaBoards.readyToCompose") : t("dramaBoards.missingShots", { count: issues.length }));

  return <section className="oh-story-sequence">
    {assembledCut !== undefined
      ? <div className="oh-story-sequence-cut" data-aspect={aspect} aria-label={t("dramaBoards.cutPreview")}>
          <header className="oh-story-sequence-cut-head">
            <div><strong>{t("dramaBoards.latestCut")}</strong><span>{assembledCut.path?.split("/").at(-1) ?? "成片.mp4"}</span></div>
            {assembledCut.path !== undefined && props.onOpenMedia !== undefined && <Button type="button" onClick={() => { props.onOpenMedia?.(assembledCut.path!); }}>{t("dramaBoards.openFile")}</Button>}
          </header>
          <ProjectVideo
            ref={videoRef}
            className="oh-story-sequence-cut-player"
            version={assembledCut}
            controls
            preload="metadata"
            onLoadedMetadata={(event) => {
              const dur = event.currentTarget.duration;
              if (Number.isFinite(dur) && dur > 0) setVideoDuration(dur);
            }}
            onTimeUpdate={(event) => { setCurrentTime(event.currentTarget.currentTime); }}
            onSeeked={(event) => { setCurrentTime(event.currentTarget.currentTime); }}
          />
          {timelineWidget}
        </div>
      : timelineWidget !== null && <div className="oh-story-sequence-cut oh-story-sequence-timeline-only">{timelineWidget}</div>}
    <div className="oh-story-sequence-summary">
      <strong>{t("dramaBoards.shotCount", { count: props.sequence.length })}</strong>
      <span>{summary}</span>
      <Button type="button" disabled={composing || issues.length > 0 || props.sequence.length < 2}
        title={composeBlocker ?? issues[0] ?? t("dramaBoards.composeHint")} onClick={props.onCompose}>
        {t("dramaBoards.compose")}
      </Button>
    </div>
    {issues.length > 0 && <ul className="oh-story-sequence-issues">
      {issues.slice(0, 3).map((issue) => <li key={issue}>{issue}</li>)}
      {issues.length > 3 && <li>{t("dramaBoards.moreIssues", { count: issues.length - 3 })}</li>}
    </ul>}
    <ol>{props.sequence.map((item, index) => {
      const version = item.versionId === undefined ? undefined : versionById.get(item.versionId);
      const choices = scopedVersions.filter((candidate) => candidate.path !== undefined && sequenceSourceEligible(item.shotId, candidate));
      const explicitMissing = item.sourceVersionId !== undefined && !choices.some((choice) => choice.id === item.sourceVersionId);
      const shot = shotById.get(item.shotId);
      const shotKeyframe = shot !== undefined && version !== undefined && (isSharedGroupVideo(shot, version) || groupVideoIds.has(version.id))
        ? selectShotVersion(shot, scopedVersions, props.selections ?? {}, "image")
        : undefined;
      const thumbnailVersion = shotKeyframe ?? version;
      const shotName = targetDisplayName(props.production, item.shotId);
      const rowCutIndex = timeline.cuts.findIndex((cut) => cut.shotIds.includes(item.shotId));
      const rowCut = rowCutIndex >= 0 ? timeline.cuts[rowCutIndex] : undefined;
      const rowActive = activeShotIds.has(item.shotId) || (activeCutIndex !== undefined && rowCutIndex === activeCutIndex);
      return <li
        key={item.shotId}
        data-shot-id={item.shotId}
        data-active={rowActive ? "true" : undefined}
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest(INTERACTIVE_CARD_DESCENDANTS) !== null) return;
          if (rowCut !== undefined) seekTimeline(rowCut.startSeconds, rowCutIndex);
        }}
      >
        <span>{String(index + 1).padStart(2, "0")}</span>
        {thumbnailVersion === undefined ? <div className="oh-story-sequence-missing">{t("dramaBoards.noVisual")}</div> : <MediaPreview version={thumbnailVersion} interactive={false} />}
        <div className="oh-story-sequence-main">
          <div className="oh-story-sequence-meta">
            <strong title={item.shotId}>{shotName}</strong>
            {shot?.durationSeconds !== undefined && <span className="oh-story-sequence-badge">{t("dramaBoards.seconds", { seconds: shot.durationSeconds })}</span>}
            {rowCut !== undefined && timeline.source === "cutlist" && <span className="oh-story-sequence-badge oh-story-sequence-cut-badge">{t("dramaBoards.cutNumber", { number: rowCut.label })}</span>}
          </div>
          <div className="oh-story-sequence-pick">
            {version === undefined && !explicitMissing && <Button type="button" className="oh-story-sequence-generate"
              aria-label={t("dramaBoards.generateShot", { name: shotName })}
              onClick={() => { props.onSelect?.(item.shotId); props.onSectionChange?.("shots"); }}>
              {t("dramaBoards.generateInShots")}
            </Button>}
            {(choices.length > 0 || explicitMissing) && <Select aria-label={t("dramaBoards.chooseSource", { name: shotName })} title={version?.path} value={item.sourceVersionId ?? ""} onChange={(event) => { chooseSource(item.shotId, event.target.value); }}>
            <option value="">{t("dramaBoards.autoSource")}</option>
            {explicitMissing && <option value={item.sourceVersionId} disabled>{t("dramaBoards.unavailableSource")}</option>}
            {choices.map((choice) => {
              // Keep storyboard version numbers and identify borrowed stills by their original title.
              const own = choice.targetId === item.shotId;
              const siblings = own && shot !== undefined ? versionsForShot(shot, props.versions) : props.versions.filter((candidate) => candidate.targetId === choice.targetId);
              const number = own || siblings.length > 1 ? ` V${String(siblings.findIndex((candidate) => candidate.id === choice.id) + 1)}` : "";
              const kind = choice.kind === "video" ? t("dramaBoards.video") : t("dramaBoards.still");
              const prefix = own ? "" : `${targetDisplayName(props.production, choice.targetId)} · `;
              return <option value={choice.id} title={choice.path} key={choice.id}>{`${prefix}${kind}${number}`}</option>;
            })}
          </Select>}
          </div>
        </div>
        <div className="oh-story-sequence-move">
          <TooltipButton type="button" tooltip={t("dramaBoards.moveUp", { name: shotName })} disabled={index === 0} onClick={() => { move(index, -1); }}><ChevronUpIcon /></TooltipButton>
          <TooltipButton type="button" tooltip={t("dramaBoards.moveDown", { name: shotName })} disabled={index === props.sequence.length - 1} onClick={() => { move(index, 1); }}><ChevronDownIcon /></TooltipButton>
        </div>
      </li>;
    })}</ol>
  </section>;
}

function SequenceTimeline({ timeline, totalDuration, currentTime, activeCutIndex, onSeek }: {
  readonly timeline: SequenceTimelineModel;
  readonly totalDuration: number;
  readonly currentTime: number;
  readonly activeCutIndex: number | undefined;
  readonly onSeek: (seconds: number, cutIndex?: number) => void;
}) {
  const { t } = useTranslation();
  const cueKinds = {
    bgm: t("dramaBoards.music"), voice: t("dramaBoards.voice"),
    sfx: t("dramaBoards.soundEffects"), sound: t("dramaBoards.originalAudio")
  };
  const safeTotal = Math.max(totalDuration, 0.1);
  const pctOf = (seconds: number): string => `${String(Math.max(0, Math.min(100, (seconds / safeTotal) * 100)))}%`;
  const progress = Math.max(0, Math.min(1, currentTime / safeTotal));
  const step = safeTotal > 120 ? 20 : safeTotal > 60 ? 10 : safeTotal > 20 ? 5 : 2;
  const ticks: number[] = [];
  for (let tick = 0; tick <= safeTotal + 0.01; tick += step) ticks.push(Math.min(safeTotal, tick));
  const shownCut = activeCutIndex === undefined ? timeline.cuts[0] : timeline.cuts[activeCutIndex];

  return <div className="oh-story-timeline" role="region" aria-label={t("dramaBoards.multitrackTimeline")}>
    <div className="oh-story-timeline-header">
      <span className="oh-story-timeline-now">
        {shownCut !== undefined
          ? `${t(timeline.source === "cutlist" ? "dramaBoards.cutNumber" : "dramaBoards.shotNumber", { number: shownCut.label })} · ${shownCut.title}`
          : t("dramaBoards.timeline")}
      </span>
      <span className="oh-story-timeline-clock">
        <em>{formatClock(currentTime)} / {formatClock(safeTotal)}</em>
        <small>{timeline.source === "cutlist"
          ? `${t("dramaBoards.cutList")} · ${t("dramaBoards.clipCount", { count: timeline.cuts.length })}`
          : `${t("dramaBoards.shotSequence")} · ${t("dramaBoards.shotCount", { count: timeline.cuts.length })}`}</small>
      </span>
    </div>
    <div className="oh-story-tl-scroll">
      <div className="oh-story-timeline-tracks oh-story-tl-canvas">
      <div className="oh-story-tl-row oh-story-tl-ruler-row" aria-hidden="true">
        <span className="oh-story-tl-label" />
        <div className="oh-story-tl-ruler">
          {ticks.map((tick, idx) => <span key={`${String(tick)}-${String(idx)}`} style={{ left: pctOf(tick) }}>{formatClock(tick)}</span>)}
        </div>
      </div>

      <div className="oh-story-tl-row">
        <span className="oh-story-tl-label">{t("dramaBoards.pictureTrack")}</span>
        <div className="oh-story-tl-track">
          {timeline.cuts.map((cut, idx) => {
            const share = cut.durationSeconds / safeTotal;
            const active = activeCutIndex === idx;
            return <Button
              key={cut.id}
              type="button"
              className="oh-story-tl-cut"
              data-cut-id={cut.id}
              data-active={active ? "true" : undefined}
              data-alt={idx % 2 === 1 ? "true" : undefined}
              data-tight={share < 0.018 ? "true" : undefined}
              style={{ left: pctOf(cut.startSeconds), width: `max(3px, calc(${pctOf(cut.durationSeconds)} - 2px))` }}
              title={`${cut.label} · ${cut.title} · ${formatClock(cut.startSeconds)} (${t("dramaBoards.seconds", { seconds: Number(cut.durationSeconds.toFixed(1)) })})`}
              aria-label={t("dramaBoards.jumpToClip", { label: cut.label, title: cut.title })}
              aria-pressed={active}
              onClick={() => { onSeek(cut.startSeconds, idx); }}
            >{cut.label}</Button>;
          })}
        </div>
      </div>

      {timeline.subtitles.length > 0 && <div className="oh-story-tl-row">
        <span className="oh-story-tl-label">{t("dramaBoards.dialogueTrack")}</span>
        <div className="oh-story-tl-track">
          {timeline.subtitles.map((sub) => {
            const dur = Math.max(0.1, sub.endSeconds - sub.startSeconds);
            const share = dur / safeTotal;
            return <Button
              key={sub.id}
              type="button"
              className="oh-story-tl-sub"
              data-tight={share < 0.015 ? "true" : undefined}
              style={{ left: pctOf(sub.startSeconds), width: `max(4px, calc(${pctOf(dur)} - 2px))` }}
              title={`${formatClock(sub.startSeconds)}–${formatClock(sub.endSeconds)} · ${sub.text}`}
              aria-label={t("dramaBoards.dialogueCue", { text: sub.text })}
              onClick={() => { onSeek(sub.startSeconds, sub.cutIndex); }}
            >{sub.text}</Button>;
          })}
        </div>
      </div>}

      {timeline.audioCues.length > 0 && <div className="oh-story-tl-row">
        <span className="oh-story-tl-label">{t("dramaBoards.audio")}</span>
        <div className="oh-story-tl-track">
          {timeline.audioCues.map((cue) => {
            const dur = Math.max(0.2, cue.endSeconds - cue.startSeconds);
            const share = dur / safeTotal;
            return <Button
              key={cue.id}
              type="button"
              className="oh-story-tl-audio"
              data-kind={cue.kind}
              data-tight={share < 0.02 ? "true" : undefined}
              style={{ left: pctOf(cue.startSeconds), width: `max(5px, calc(${pctOf(dur)} - 2px))` }}
              title={`${cueKinds[cue.kind]} · ${cue.label}`}
              aria-label={t("dramaBoards.audioCue", { label: cue.label })}
              onClick={() => { onSeek(cue.startSeconds); }}
            >{cue.label}</Button>;
          })}
        </div>
      </div>}

      <div
        className="oh-story-tl-playhead"
        aria-hidden="true"
        style={{ left: `calc(var(--tl-label-width, 46px) + (100% - var(--tl-label-width, 46px)) * ${String(progress)})` }}
      />
      </div>
    </div>
  </div>;
}

function ChevronUpIcon() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4.5 10L8 6.5L11.5 10" />
  </svg>;
}

function ChevronDownIcon() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4.5 6.5L8 10L11.5 6.5" />
  </svg>;
}
