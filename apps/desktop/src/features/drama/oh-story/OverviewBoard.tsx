// Adapted from zenstory-ai/oh-story-dsh@30ed909 (MIT). See LICENSE.
import { Button } from "../../../components/ui";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Check as CheckIcon, ChevronRight as ChevronRightIcon } from "lucide-react";
import { deduplicateEpisodeAssets, productionCompleteness } from "./drama-production";
import { parseCutList, parseEpisodeAspect, parseEpisodeTitle, parseScreenplayScenes } from "./screenplay";
import { findAssembledCut, isVisualMediaVersion, selectShotVersion, versionsForAssetEntry } from "./media";
import { selectedVersionForTarget } from "./production-runtime";
import { formatClock } from "./timeline";
import type { Props } from "./board-props";
import { ProjectImage, ProjectVideo } from "../Media";

function sampleEvenly<T>(items: readonly T[], maxCount: number): readonly T[] {
  if (items.length <= maxCount) return items;
  if (maxCount <= 1) return items.slice(0, maxCount);
  const result: T[] = [];
  for (let index = 0; index < maxCount; index += 1) {
    const picked = items[Math.round((index * (items.length - 1)) / (maxCount - 1))];
    if (picked !== undefined) result.push(picked);
  }
  return result;
}

export function OverviewBoard(props: Props) {
  const { t } = useTranslation();
  function formatDurationShort(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds <= 0) return "";
    if (seconds >= 60) return formatClock(seconds);
    return t("dramaBoards.seconds", { seconds: Number(seconds.toFixed(1)) });
  }

  const episodeDirectory = props.production.episodeDirectory;
  const episodeCode = episodeDirectory.split("/").at(-1) ?? episodeDirectory;
  const episodeTitle = parseEpisodeTitle(props.documents, episodeDirectory);
  const aspect = parseEpisodeAspect(props.documents, episodeDirectory);
  const screenplayPath = `${episodeDirectory}/剧本.md`;
  const visualPath = `${episodeDirectory}/视觉设定.md`;
  const imagePromptPath = `${episodeDirectory}/图片提示词.md`;
  const videoPromptPath = `${episodeDirectory}/视频提示词.md`;
  const cutListPath = `${episodeDirectory}/剪辑单.md`;

  const screenplayText = props.documents?.[screenplayPath] ?? "";
  const scenes = useMemo(() => parseScreenplayScenes(screenplayPath, screenplayText), [screenplayPath, screenplayText]);
  const cutList = useMemo(() => parseCutList(cutListPath, props.documents?.[cutListPath] ?? ""), [cutListPath, props.documents]);
  const dedupAssets = useMemo(() => deduplicateEpisodeAssets(props.production), [props.production]);
  const assembledCut = useMemo(
    () => findAssembledCut(props.versions, props.libraryVersions, episodeDirectory),
    [episodeDirectory, props.libraryVersions, props.versions]
  );

  const shotPreviews = useMemo(() => props.production.shots.map((shot, index) => {
    const keyframe = selectShotVersion(shot, props.versions, props.selections, "image");
    const video = selectShotVersion(shot, props.versions, props.selections, "video");
    return { shot, index: index + 1, keyframe, video, media: keyframe ?? video };
  }), [props.production.shots, props.selections, props.versions]);

  const assetPreviews = useMemo(() => {
    const order = { character: 0, scene: 1, prop: 2, state: 3, unknown: 4 } as const;
    return dedupAssets
      .map((entry) => {
        const media = versionsForAssetEntry(entry, props.versions).filter(isVisualMediaVersion);
        const image = selectedVersionForTarget(entry.asset.id, media, props.selections, "image") ?? media.at(-1);
        return { entry, image };
      })
      .sort((left, right) => {
        const leftHas = left.image === undefined ? 1 : 0;
        const rightHas = right.image === undefined ? 1 : 0;
        if (leftHas !== rightHas) return leftHas - rightHas;
        return order[left.entry.asset.kind] - order[right.entry.asset.kind];
      });
  }, [dedupAssets, props.selections, props.versions]);

  const firstShotWithMedia = shotPreviews.find((item) => item.media !== undefined);
  const firstAssetWithMedia = assetPreviews.find((item) => item.image !== undefined);
  const totalShotSeconds = props.production.shots.reduce((sum, shot) => sum + (shot.durationSeconds ?? 0), 0);
  const displayDuration = cutList !== undefined && cutList.totalSeconds > 0
    ? cutList.totalSeconds
    : totalShotSeconds;
  const totalLines = scenes.reduce((sum, scene) => sum + scene.dialogueCount, 0);
  const readyAssetCount = assetPreviews.filter((item) => item.image !== undefined).length;
  const readyKeyframeCount = shotPreviews.filter((item) => item.keyframe !== undefined).length;
  const readyVideoCount = shotPreviews.filter((item) => item.video !== undefined).length;
  const shotCount = props.production.shots.length;
  const imagePromptCount = dedupAssets.filter((entry) => entry.kind === "prompt" && entry.asset.prompt !== undefined).length;
  const videoPromptCount = props.production.shots.filter((shot) => productionCompleteness(shot).motion).length;

  const facts = [
    displayDuration > 0 ? t(assembledCut !== undefined || cutList !== undefined
      ? "dramaBoards.cutDuration" : "dramaBoards.storyboardDuration", { duration: formatDurationShort(displayDuration) }) : undefined,
    shotCount > 0 ? t("dramaBoards.shotCount", { count: shotCount }) : undefined,
    dedupAssets.length > 0 ? t("dramaBoards.assetCount", { count: dedupAssets.length }) : undefined
  ].filter((value): value is string => value !== undefined);

  const promptPath = props.production.documentPaths.includes(videoPromptPath) || props.documents?.[videoPromptPath] !== undefined
    ? videoPromptPath : imagePromptPath;
  const stages: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly state: DramaStageState;
    readonly targetPath?: string | undefined;
    readonly fact: string;
    readonly onClick: () => void;
  }> = [
    {
      id: "script",
      targetPath: screenplayPath,
      label: t("dramaBoards.script"),
      state: screenplayText.trim() !== "" || props.production.documentPaths.includes(screenplayPath) ? "done" : "todo",
      fact: scenes.length > 0
        ? [t("dramaBoards.sceneCount", { count: scenes.length }), totalLines > 0 ? t("dramaBoards.lineCount", { count: totalLines }) : undefined].filter(Boolean).join(" · ")
        : screenplayText.trim() !== "" ? t("dramaBoards.written") : t("dramaBoards.notStarted"),
      onClick: () => { props.onNavigate({ path: screenplayPath, offset: 0, id: screenplayPath }); }
    },
    {
      id: "settings",
      targetPath: dedupAssets.length === 0 ? visualPath : undefined,
      label: t("dramaBoards.visualAssets"),
      state: stageState(readyAssetCount, dedupAssets.length),
      fact: dedupAssets.length > 0
        ? [t("dramaBoards.assetCount", { count: dedupAssets.length }), t("dramaBoards.imagesReady", { ready: readyAssetCount, total: dedupAssets.length })].join(" · ")
        : t("dramaBoards.notStarted"),
      onClick: () => {
        if (dedupAssets.length > 0) props.onSectionChange("assets");
        else props.onNavigate({ path: visualPath, offset: 0, id: visualPath });
      }
    },
    {
      id: "shots",
      label: t("dramaBoards.storyboard"),
      state: stageState(readyKeyframeCount + readyVideoCount, shotCount * 2),
      fact: shotCount > 0
        ? [
          t("dramaBoards.shotCount", { count: shotCount }),
          totalShotSeconds > 0 ? formatDurationShort(totalShotSeconds) : undefined,
          t("dramaBoards.keyframeProgress", { ready: readyKeyframeCount, total: shotCount }),
          t("dramaBoards.videoProgress", { ready: readyVideoCount, total: shotCount })
        ].filter(Boolean).join(" · ")
        : t("dramaBoards.notStarted"),
      onClick: () => { props.onSectionChange("shots"); }
    },
    {
      id: "prompts",
      targetPath: promptPath,
      label: t("dramaBoards.prompts"),
      state: stageState(imagePromptCount + videoPromptCount, dedupAssets.length + shotCount),
      fact: [
        dedupAssets.length > 0 ? t("dramaBoards.imageProgress", { ready: imagePromptCount, total: dedupAssets.length }) : undefined,
        shotCount > 0 ? t("dramaBoards.videoProgress", { ready: videoPromptCount, total: shotCount }) : undefined,
        props.production.music.length > 0 ? t("dramaBoards.musicTotal", { total: props.production.music.length }) : undefined
      ].filter(Boolean).join(" · ") || t("dramaBoards.notStarted"),
      onClick: () => {
        props.onNavigate({ path: promptPath, offset: 0, id: promptPath });
      }
    },
    {
      id: "film",
      label: t("dramaBoards.editing"),
      state: assembledCut !== undefined ? "done" : cutList !== undefined ? "partial" : "todo",
      fact: [
        cutList !== undefined ? t("dramaBoards.clipCount", { count: cutList.cuts.length }) : undefined,
        cutList !== undefined ? formatClock(cutList.totalSeconds) : undefined,
        assembledCut !== undefined ? t("dramaBoards.rendered") : cutList !== undefined ? t("dramaBoards.notRendered") : t("dramaBoards.notAssembled")
      ].filter(Boolean).join(" · "),
      onClick: () => { props.onSectionChange("sequence"); }
    }
  ];

  const mediaShots = shotPreviews.filter((item) => item.media !== undefined);
  const sampledShots = mediaShots.length > 6
    ? sampleEvenly(mediaShots, 6)
    : [...mediaShots, ...shotPreviews.filter((item) => item.media === undefined)].slice(0, 6);
  const generatedAssets = assetPreviews.filter((item) => item.image !== undefined);
  const shownAssets = (generatedAssets.length > 0 ? generatedAssets : assetPreviews).slice(0, 6);

  return <section className="oh-drama-overview" aria-label={t("dramaBoards.episodeOverview")}>
    <div className="oh-drama-overview-hero" data-aspect={aspect} data-has-media={assembledCut !== undefined || firstShotWithMedia !== undefined || firstAssetWithMedia !== undefined ? "true" : "false"}>
      <div className="oh-drama-overview-media">
        {assembledCut !== undefined
          ? <div className="oh-drama-overview-stage">
              <ProjectVideo
                className="oh-drama-overview-player"
                version={assembledCut}
                controls
                playsInline
                preload="metadata"
                aria-label={t("dramaBoards.episodeCut")}
              />
              <span className="oh-drama-overview-media-badge">{t("dramaBoards.latestCut")}</span>
            </div>
          : firstShotWithMedia?.media !== undefined
            ? <Button
                type="button"
                className="oh-drama-overview-stage oh-drama-overview-stage-link"
                onClick={() => { props.onSelect(firstShotWithMedia.shot.id); props.onSectionChange("shots"); }}
              >
                {firstShotWithMedia.media.kind === "image"
                  ? <ProjectImage version={firstShotWithMedia.media} alt={firstShotWithMedia.shot.title} loading="lazy" />
                  : <ProjectVideo version={firstShotWithMedia.media} muted playsInline preload="metadata" />}
                <span className="oh-drama-overview-media-badge">{t(firstShotWithMedia.media.kind === "image" ? "dramaBoards.previewKeyframe" : "dramaBoards.previewVideo", {
                  number: String(firstShotWithMedia.index).padStart(2, "0")
                })}</span>
              </Button>
            : firstAssetWithMedia?.image !== undefined
              ? <Button
                  type="button"
                  className="oh-drama-overview-stage oh-drama-overview-stage-link"
                  onClick={() => { props.onSelect(firstAssetWithMedia.entry.asset.id); props.onSectionChange("assets"); }}
                >
                  <ProjectImage className="oh-drama-portrait-frame" version={firstAssetWithMedia.image} alt={firstAssetWithMedia.entry.asset.title} loading="lazy" />
                  <span className="oh-drama-overview-media-badge">{t("dramaBoards.previewAsset", { name: firstAssetWithMedia.entry.asset.title })}</span>
                </Button>
              : <div className="oh-drama-overview-empty-frame">
                  <strong>{t("dramaBoards.noPreview")}</strong>
                  <span>{shotCount > 0 ? t("dramaBoards.previewHint") : t("dramaBoards.overviewHint")}</span>
                </div>}
      </div>
      <div className="oh-drama-overview-panel">
        <header className="oh-drama-overview-head">
          <span className="oh-drama-overview-eyebrow">{episodeCode}</span>
          <h2>{episodeTitle}</h2>
          {facts.length > 0 && <p className="oh-drama-overview-facts">{facts.join(" · ")}</p>}
        </header>
        <div className="oh-drama-overview-stages" role="group" aria-label={t("dramaBoards.episodeProgress")}>
          {stages.map((stage) => <Button
            key={stage.id}
            type="button"
            className="oh-drama-stage-row"
            data-stage={stage.id}
            data-state={stage.state}
            disabled={stage.targetPath !== undefined && props.updatingPaths?.includes(stage.targetPath)}
            onClick={stage.onClick}
          >
            <span className="oh-drama-stage-mark" aria-hidden="true">{stage.state === "done" && <CheckIcon size={14} />}</span>
            <span className="oh-drama-stage-name">{stage.label}</span>
            <span className="oh-drama-stage-fact">{stage.fact}</span>
            <ChevronRightIcon size={14} className="oh-drama-stage-chevron" />
          </Button>)}
        </div>
      </div>
    </div>

    {(sampledShots.length > 0 || scenes.length > 0 || shownAssets.length > 0) && <div className="oh-drama-overview-more">
      {sampledShots.length > 0 && <section className="oh-drama-overview-section oh-drama-overview-shots" aria-label={t("dramaBoards.storyboardPreview")}>
        <header className="oh-drama-section-head">
          <div><h3>{t("dramaBoards.storyboardPreview")}</h3><span>{t("dramaBoards.shotCount", { count: shotCount })}</span></div>
          <Button type="button" className="oh-drama-section-link" onClick={() => { props.onSectionChange("shots"); }}>{t("dramaBoards.viewAll")}<ChevronRightIcon size={14} /></Button>
        </header>
        <div className="oh-drama-overview-shot-grid" data-aspect={aspect}>
          {sampledShots.map(({ shot, index, media }) => <Button
            key={shot.id}
            type="button"
            className="oh-drama-overview-shot-card"
            onClick={() => { props.onSelect(shot.id); props.onSectionChange("shots"); }}
          >
            <div className="oh-drama-overview-shot-pic">
              {media === undefined
                ? <div className="oh-drama-overview-shot-empty" aria-hidden="true"><span>{String(index).padStart(2, "0")}</span></div>
                : media.kind === "image"
                  ? <ProjectImage version={media} alt={shot.title} loading="lazy" />
                  : <ProjectVideo version={media} muted playsInline preload="metadata" />}
              {media !== undefined && <span className="oh-drama-overview-shot-num">{String(index).padStart(2, "0")}</span>}
              {media !== undefined && shot.durationSeconds !== undefined && <span className="oh-drama-overview-shot-dur">{t("dramaBoards.seconds", { seconds: shot.durationSeconds })}</span>}
            </div>
            <div className="oh-drama-overview-shot-title" title={shot.title}>{shot.title}</div>
          </Button>)}
        </div>
      </section>}

      {(scenes.length > 0 || shownAssets.length > 0) && <div className="oh-drama-overview-split" data-columns={scenes.length > 0 && shownAssets.length > 0 ? "two" : "one"}>
        {scenes.length > 0 && <section className="oh-drama-overview-section oh-drama-overview-scenes" aria-label={t("dramaBoards.sceneOutline")}>
          <header className="oh-drama-section-head">
            <div><h3>{t("dramaBoards.sceneOutline")}</h3><span>{t("dramaBoards.sceneCount", { count: scenes.length })}</span></div>
            <Button type="button" className="oh-drama-section-link" disabled={props.updatingPaths?.includes(screenplayPath)} onClick={() => { props.onNavigate({ path: screenplayPath, offset: 0, id: screenplayPath }); }}>{t("dramaBoards.viewScript")}<ChevronRightIcon size={14} /></Button>
          </header>
          <div className="oh-drama-scene-list">
            {scenes.map((scene) => {
              const sceneShotCount = props.production.shots.filter((shot) => shot.sceneIds.includes(scene.id) || shot.source === scene.id).length;
              const meta = [
                scene.space,
                scene.time,
                sceneShotCount > 0 ? t("dramaBoards.shotCount", { count: sceneShotCount }) : undefined,
                scene.dialogueCount > 0 ? t("dramaBoards.lineCount", { count: scene.dialogueCount }) : undefined
              ].filter(Boolean).join(" · ");
              return <Button
                key={scene.id}
                type="button"
                className="oh-drama-scene-row"
                disabled={props.updatingPaths?.includes(scene.path)}
                onClick={() => { props.onNavigate({ path: scene.path, offset: scene.offset, id: scene.id }); }}
              >
                <span className="oh-drama-scene-id">{scene.shortId}</span>
                <span className="oh-drama-scene-main">
                  <strong className="oh-drama-scene-place">{scene.place}</strong>
                  {meta !== "" && <small className="oh-drama-scene-meta">{meta}</small>}
                </span>
                <ChevronRightIcon size={14} className="oh-drama-stage-chevron" />
              </Button>;
            })}
          </div>
        </section>}

        {shownAssets.length > 0 && <section className="oh-drama-overview-section oh-drama-overview-assets" aria-label={t("dramaBoards.visualAssets")}>
          <header className="oh-drama-section-head">
            <div><h3>{t("dramaBoards.visualAssets")}</h3><span>{t("dramaBoards.assetCount", { count: dedupAssets.length })}</span></div>
            <Button type="button" className="oh-drama-section-link" onClick={() => { props.onSectionChange("assets"); }}>{t("dramaBoards.viewAll")}<ChevronRightIcon size={14} /></Button>
          </header>
          <div className="oh-drama-overview-asset-grid">
            {shownAssets.map(({ entry, image }) => <Button
              key={entry.asset.id}
              type="button"
              className="oh-drama-overview-asset-card"
              onClick={() => { props.onSelect(entry.asset.id); props.onSectionChange("assets"); }}
            >
              <div className="oh-drama-overview-asset-pic" data-kind={entry.asset.kind}>
                {image === undefined
                  ? <div className="oh-story-asset-placeholder" aria-hidden="true">{t(`dramaBoards.assetGlyph_${entry.asset.kind}`)}</div>
                  : image.kind === "image"
                    ? <ProjectImage version={image} alt={entry.asset.title} loading="lazy" />
                    : <ProjectVideo version={image} muted playsInline preload="metadata" />}
              </div>
              <div className="oh-drama-overview-asset-meta">
                <strong title={entry.asset.title}>{entry.asset.title}</strong>
                <span>{t(`dramaBoards.assetKind_${entry.asset.kind}`)}</span>
              </div>
            </Button>)}
          </div>
        </section>}
      </div>}
    </div>}
  </section>;
}

type DramaStageState = "done" | "partial" | "todo";

/** A stage is done only when everything it counts exists. */
function stageState(ready: number, total: number): DramaStageState {
  return total === 0 ? "todo" : ready >= total ? "done" : "partial";
}
