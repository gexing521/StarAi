// Adapted from zenstory-ai/oh-story-dsh@30ed909 (MIT). See LICENSE.
import { Button, Input, Select } from "../../../components/ui";
import { useState, useMemo, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Check as CheckIcon } from "lucide-react";
import { deduplicateEpisodeAssets, targetDisplayName, type DramaEpisodeProduction, type DramaMusicPrompt, type DramaDocumentTarget } from "./drama-production";
import { selectedVersionForTarget } from "./production-runtime";
import { batchProductionCandidates, cleanAssetDescription, effectiveMediaKind, INTERACTIVE_CARD_DESCENDANTS, isAudioMediaVersion, isVisualMediaVersion, mediaLibraryDisplayName, selectShotCardPreview, selectShotVersion, versionsForAssetEntry, versionsForShot, type DramaMediaVersion } from "./media";
import type { Props } from "./board-props";
import { MediaPreview } from "../Media";

export function ShotBoard(props: Props & {
  readonly submittingIds: ReadonlySet<string>;
  readonly onCreateJob: (targetId: string, kind: "image" | "video", prompt: string) => Promise<void>;
  readonly onBatch: (kind: "image" | "video") => Promise<void>;
  readonly onVoice: (targetId: string) => void;
}) {
  const { t } = useTranslation();
  const selectedRef = useScrollIntoView(props.selectedId);
  const episodeLabel = props.production.episodeDirectory.split("/").at(-1) ?? props.production.episodeDirectory;
  const imageBatchCount = batchProductionCandidates(props.production, "image").length;
  const videoBatchCount = batchProductionCandidates(props.production, "video").length;
  if (props.production.shots.length === 0) return <section className="oh-story-shot-board">
    <MissingDocument
      updatingPaths={props.updatingPaths}
      document={`${props.production.episodeDirectory}/分镜.md`}
      documentPaths={props.production.documentPaths}
      what={t("dramaBoards.shots")}
      onNavigate={props.onNavigate}
      onDiscuss={props.onContinueInChat === undefined ? undefined : () => {
        props.onContinueInChat?.(undefined, t("dramaBoards.requestShots", { episode: episodeLabel }));
      }}
    />
  </section>;
  return <section className="oh-story-shot-board"><div className="oh-story-production-actions">
      <Button type="button" disabled={imageBatchCount === 0 || props.submittingIds.has("batch:image")}
        title={imageBatchCount === 0 ? t("dramaBoards.noBatchKeyframes") : t("dramaBoards.batchKeyframeHint", { count: imageBatchCount })}
        onClick={() => { void props.onBatch("image"); }}>
        {props.submittingIds.has("batch:image") ? t("dramaBoards.submitting") : t("dramaBoards.batchKeyframes")}
      </Button>
      <Button type="button" disabled={videoBatchCount === 0 || props.submittingIds.has("batch:video")}
        title={videoBatchCount === 0 ? t("dramaBoards.noBatchVideos") : t("dramaBoards.batchVideoHint", { count: videoBatchCount })}
        onClick={() => { void props.onBatch("video"); }}>
        {props.submittingIds.has("batch:video") ? t("dramaBoards.submitting") : t("dramaBoards.batchVideos")}
      </Button>
    </div>
    <div className="oh-story-shot-grid">{props.production.shots.map((shot, index) => {
    const versions = versionsForShot(shot, props.versions);
    const selectedImage = selectShotVersion(shot, props.versions, props.selections, "image");
    const selectedVideo = selectShotVersion(shot, props.versions, props.selections, "video");
    const selected = selectShotCardPreview(shot, versions, props.selections, selectedImage, selectedVideo);
    const videoPrompt = shot.group?.prompt ?? shot.motion?.prompt;
    const videoTargetId = shot.group?.prompt !== undefined
      ? shot.group.id
      : shot.motion?.prompt !== undefined
        ? shot.motion.id
        : shot.group?.id ?? shot.motion?.id ?? shot.id;
    const jobs = props.jobs.filter(job => (job.targetIds ?? [job.targetId]).some(id => id === shot.id || id === videoTargetId));
    const latest = jobs.findLast(job => job.status === "pending" || job.status === "running") ?? jobs.at(-1);
    return <article
      className="oh-story-shot-card"
      role="group"
      tabIndex={0}
      aria-label={t("dramaBoards.shotCard", { name: shot.title })}
      ref={props.selectedId === shot.id ? selectedRef : undefined}
      data-selected={props.selectedId === shot.id || undefined}
      key={shot.id}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          props.onSelect(shot.id);
        }
      }}
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest(INTERACTIVE_CARD_DESCENDANTS) !== null) return;
        props.onSelect(shot.id);
      }}
    >
      {selected === undefined ? <div className="oh-story-shot-placeholder">
        <strong>{t("dramaBoards.shotNumber", { number: String(index + 1).padStart(2, "0") })}</strong>
        <span>{t("dramaBoards.noVisual")}</span>
      </div> : <MediaPreview version={selected} />}
      <header>
        <h3 title={shot.title}><small>{String(index + 1).padStart(2, "0")}</small>{shot.title}</h3>
        <span>{shot.durationSeconds === undefined ? t("dramaBoards.durationUnknown") : t("dramaBoards.seconds", { seconds: shot.durationSeconds })}</span>
      </header>
      {shot.shotSpec !== undefined && <p>{shot.shotSpec}</p>}
      {latest && <div className="studio-progress" data-status={latest.status} role="status">
        <Button onClick={() => props.onSectionChange("tasks")}>{t(`drama.kind.${latest.kind}`)} · {t(`drama.status.${latest.status}`)}</Button>
      </div>}
      <dl>
        <dt>{t("dramaBoards.start")}</dt><dd>{shot.start ?? t("dramaBoards.notSpecified")}</dd>
        <dt>{t("dramaBoards.end")}</dt><dd>{shot.end ?? t("dramaBoards.notSpecified")}</dd>
      </dl>
      {versions.length > 0 && <div className="oh-story-shot-status">
        {selectedImage !== undefined && <span><CheckIcon size={12} />{t("dramaBoards.keyframe")}</span>}
        {selectedVideo !== undefined && <span><CheckIcon size={12} />{t("dramaBoards.video")}</span>}
      </div>}
      <div className="oh-story-reference-links">
        {shot.sceneIds.length > 0 ? shot.sceneIds.map((sceneId) => <ReferenceButton updatingPaths={props.updatingPaths} key={sceneId} id={sceneId} production={props.production} documents={props.documents} onNavigate={props.onNavigate} />)
          : shot.source !== undefined && <ReferenceButton updatingPaths={props.updatingPaths} id={shot.source} production={props.production} documents={props.documents} onNavigate={props.onNavigate} />}
        {shot.references.map((id) => <ReferenceButton updatingPaths={props.updatingPaths} id={id} production={props.production} onNavigate={props.onNavigate} key={id} />)}
        {shot.group !== undefined && <ReferenceButton updatingPaths={props.updatingPaths} id={shot.group.id} production={props.production} onNavigate={props.onNavigate} />}
      </div>
      <div className="oh-story-card-actions">
        <Button type="button" data-quiet="true" onClick={() => props.onContinueInChat?.(shot.id)}>{t("dramaBoards.editShot")}</Button>
        {shot.keyframePrompt !== undefined && <Button type="button" data-quiet={selectedImage !== undefined ? "true" : undefined}
          disabled={props.submittingIds.has(`image:${shot.id}`)}
          onClick={(event) => { event.stopPropagation(); void props.onCreateJob(shot.id, "image", shot.keyframePrompt ?? ""); }}>
          {props.submittingIds.has(`image:${shot.id}`) ? t("dramaBoards.submitting")
            : selectedImage !== undefined ? t("dramaBoards.regenerateKeyframe") : t("dramaBoards.generateKeyframe")}
        </Button>}
        {videoPrompt !== undefined && <Button type="button" data-quiet={selectedVideo !== undefined ? "true" : undefined}
          disabled={props.submittingIds.has(`video:${videoTargetId}`)}
          onClick={(event) => { event.stopPropagation(); void props.onCreateJob(videoTargetId, "video", videoPrompt); }}>
          {props.submittingIds.has(`video:${videoTargetId}`) ? t("dramaBoards.submitting")
            : selectedVideo !== undefined ? t("dramaBoards.regenerateVideo") : t("dramaBoards.generateVideo")}
        </Button>}
        <Button type="button" data-quiet="true" className="studio-voice-button" disabled={props.submittingIds.has(`music:${shot.id}`)}
          onClick={event => { event.stopPropagation(); props.onVoice(shot.id); }}>{t("drama.voice")}</Button>
      </div>
      {versions.length > 1 && <VersionStrip targetId={shot.id} versions={versions} selectedVersionId={selected?.id} selections={props.selections} onSelectionsChange={props.onSelectionsChange} />}
      <details className="oh-story-card-details" onClick={(event) => { event.stopPropagation(); }}>
        <summary>{t("dramaBoards.promptsAndSource")}</summary>
        <PromptText label={t("dramaBoards.keyframe")} text={shot.keyframePrompt} />
        <PromptText label={t("dramaBoards.video")} text={videoPrompt} />
        <Button type="button" disabled={props.updatingPaths?.includes(shot.path)} onClick={() => { props.onNavigate({ path: shot.path, offset: shot.offset, id: shot.id }); }}>{t("dramaBoards.viewSource")}</Button>
        <small>{shot.id}</small>
      </details>
    </article>;
  })}</div>
    </section>;
}

export function AssetBoard(props: Props & {
  readonly submittingIds: ReadonlySet<string>;
  readonly onCreateJob: (targetId: string, kind: "image" | "video", prompt: string) => Promise<void>;
  readonly onWriteImagePrompts: (visual: { readonly id: string; readonly title: string; readonly path?: string | undefined }) => Promise<void>;
  readonly onPrepareMusic: (music: DramaMusicPrompt) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<"all" | "image" | "video" | "audio">("all");
  const assets = useMemo(() => deduplicateEpisodeAssets(props.production), [props.production]);
  const musicItems = props.production.music;
  const needle = query.trim().toLocaleLowerCase();
  const library = props.libraryVersions.filter((version) => (kind === "all" || effectiveMediaKind(version) === kind) && (needle === "" || `${targetDisplayName(props.production, version.targetId)} ${version.targetId} ${version.path ?? ""}`.toLocaleLowerCase().includes(needle)));
  const selectedRef = useScrollIntoView(props.selectedId);
  const referenceTarget = props.selectedId?.startsWith("SHOT-") === true ? props.selectedId : undefined;
  const referenceName = referenceTarget === undefined ? undefined : targetDisplayName(props.production, referenceTarget);
  const episodeLabel = props.production.episodeDirectory.split("/").at(-1) ?? props.production.episodeDirectory;
  const toggleReference = (versionId: string) => {
    if (referenceTarget === undefined) return;
    const current = props.manualReferences[referenceTarget] ?? [];
    const next = current.includes(versionId) ? current.filter((id) => id !== versionId) : [...current, versionId];
    const mutable = Object.fromEntries(Object.entries(props.manualReferences).map(([target, ids]) => [target, [...ids]]));
    props.onManualReferencesChange({ ...mutable, [referenceTarget]: next });
  };
  if (assets.length === 0 && musicItems.length === 0 && props.libraryVersions.length === 0) return <section className="oh-story-assets">
    <MissingDocument
      updatingPaths={props.updatingPaths}
      document={`${props.production.episodeDirectory}/图片提示词.md`}
      documentPaths={props.production.documentPaths}
      what={t("dramaBoards.assets")}
      onNavigate={props.onNavigate}
      onDiscuss={props.onContinueInChat === undefined ? undefined : () => {
        props.onContinueInChat?.(undefined, t("dramaBoards.requestAssets", { episode: episodeLabel }));
      }}
    />
  </section>;
  return <section className="oh-story-assets">
    <div className="oh-story-asset-grid">{assets.map((entry) => {
      const asset = entry.asset;
      const kindLabel = t(`dramaBoards.assetKind_${asset.kind}`);
      const unresolvedVisual = entry.kind === "visual";
      const prompt = entry.kind === "prompt" ? entry.asset.prompt : undefined;
      const description = entry.kind === "visual"
        ? cleanAssetDescription(entry.asset.description)
        : cleanAssetDescription(entry.asset.purpose ?? entry.asset.reference ?? entry.visual?.description);
      const versions = versionsForAssetEntry(entry, props.versions);
      const visualAssetVersions = versions.filter(isVisualMediaVersion);
      const selected = selectedVersionForTarget(asset.id, visualAssetVersions, props.selections, "image") ?? visualAssetVersions.at(-1);
      return <article
        className="oh-story-asset-card"
        role="group"
        tabIndex={0}
        aria-label={t("dramaBoards.assetCard", { name: asset.title })}
        ref={props.selectedId === asset.id ? selectedRef : undefined}
        data-selected={props.selectedId === asset.id || undefined}
        key={asset.id}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            props.onSelect(asset.id);
          }
        }}
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest(INTERACTIVE_CARD_DESCENDANTS) !== null) return;
          props.onSelect(asset.id);
        }}
      >
        <div className="oh-story-asset-media" data-kind={asset.kind}>
          {selected === undefined ? <div className="oh-story-asset-placeholder" aria-hidden="true">{t(`dramaBoards.assetGlyph_${asset.kind}`)}</div> : <MediaPreview version={selected} />}
          <small>{kindLabel}</small>
        </div>
        <div className="oh-story-asset-head">
          <h3>{asset.title}</h3>
          {(selected !== undefined || unresolvedVisual) && <span className="oh-story-status-chip" data-status={selected !== undefined ? "ready" : "warning"}>
            <i aria-hidden />{selected !== undefined ? t("dramaBoards.generated") : t("dramaBoards.needsPrompt")}
          </span>}
        </div>
        <p className="oh-story-asset-description">{description ?? t("dramaBoards.assetReference", { kind: kindLabel })}</p>
        <div className="oh-story-card-actions">{unresolvedVisual
          ? <Button type="button" disabled={props.submittingIds.has(`prompt:${asset.id}`)} onClick={() => { void props.onWriteImagePrompts(asset); }}>
              {props.submittingIds.has(`prompt:${asset.id}`) ? t("dramaBoards.submitting") : t("dramaBoards.writeImagePrompt")}
            </Button>
          : prompt !== undefined && <Button type="button" data-quiet={selected !== undefined ? "true" : undefined}
              disabled={props.submittingIds.has(`image:${asset.id}`)} onClick={() => { void props.onCreateJob(asset.id, "image", prompt); }}>
              {props.submittingIds.has(`image:${asset.id}`) ? t("dramaBoards.submitting")
                : selected !== undefined ? t("dramaBoards.regenerate") : t("dramaBoards.generateAsset")}
            </Button>}
        </div>
        {versions.length > 1 && <VersionStrip targetId={asset.id} versions={versions} selectedVersionId={selected?.id} selections={props.selections} onSelectionsChange={props.onSelectionsChange} />}
        <details className="oh-story-card-details">
          <summary>{t("dramaBoards.promptsAndSource")}</summary>
          <PromptText label={t("dramaBoards.image")} text={prompt} />
          <Button type="button" disabled={props.updatingPaths?.includes(asset.path)} onClick={() => { props.onNavigate({ path: asset.path, offset: asset.offset, id: asset.id }); }}>{t("dramaBoards.viewSource")}</Button>
          <small>{asset.id}</small>
        </details>
      </article>;
    })}{musicItems.map((music) => {
      const versions = props.versions.filter((version) => version.targetId === music.id);
      const selected = versions.find((version) => version.id === props.selections[music.id]) ?? versions.at(-1);
      return <article
        className="oh-story-asset-card oh-story-music-card"
        role="group"
        tabIndex={0}
        aria-label={t("dramaBoards.musicCard", { name: music.title })}
        ref={props.selectedId === music.id ? selectedRef : undefined}
        data-selected={props.selectedId === music.id || undefined}
        key={music.id}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            props.onSelect(music.id);
          }
        }}
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest(INTERACTIVE_CARD_DESCENDANTS) !== null) return;
          props.onSelect(music.id);
        }}
      >
        <div className="oh-story-asset-media" data-kind="music">
          {selected === undefined ? <div className="oh-story-asset-placeholder" aria-hidden="true">{t("dramaBoards.assetGlyph_music")}</div> : <MediaPreview version={selected} />}
          <small>{t("dramaBoards.music")}</small>
        </div>
        <div className="oh-story-asset-head">
          <h3>{music.title}</h3>
          {selected !== undefined && <span className="oh-story-status-chip" data-status="ready"><i aria-hidden />{t("dramaBoards.generated")}</span>}
        </div>
        <p className="oh-story-asset-description">{music.purpose ?? music.mood ?? music.range ?? t("dramaBoards.musicDescription")}</p>
        <div className="oh-story-card-actions">
          {music.prompt !== undefined && <Button type="button" data-quiet={selected !== undefined ? "true" : undefined}
            disabled={props.submittingIds.has(`music:${music.id}`)} onClick={() => { void props.onPrepareMusic(music); }}>
            {props.submittingIds.has(`music:${music.id}`) ? t("dramaBoards.submitting")
              : selected !== undefined ? t("dramaBoards.regenerate") : t("dramaBoards.generateAsset")}
          </Button>}
        </div>
        {versions.length > 1 && <VersionStrip targetId={music.id} versions={versions} selectedVersionId={selected?.id} selections={props.selections} onSelectionsChange={props.onSelectionsChange} />}
        <details className="oh-story-card-details">
          <summary>{t("dramaBoards.promptsAndSource")}</summary>
          <PromptText label={t("dramaBoards.music")} text={music.prompt} />
          {music.range !== undefined && <PromptText label={t("dramaBoards.range")} text={music.range} />}
          <Button type="button" disabled={props.updatingPaths?.includes(music.path)} onClick={() => { props.onNavigate({ path: music.path, offset: music.offset, id: music.id }); }}>{t("dramaBoards.viewSource")}</Button>
          <small>{music.id}</small>
        </details>
      </article>;
    })}</div>
    <div className="oh-story-media-library">
      <header>
        <div>
          <strong>{t("dramaBoards.mediaLibrary")}</strong>
          <span>{t("dramaBoards.libraryCount", { shown: library.length, count: props.libraryVersions.length })}</span>
        </div>
        <div>
          <Input aria-label={t("dramaBoards.searchMedia")} value={query} placeholder={t("dramaBoards.searchPlaceholder")} onChange={(event) => { setQuery(event.target.value); }} />
          <Select aria-label={t("dramaBoards.filterMedia")} value={kind} onChange={(event) => { setKind(event.target.value as typeof kind); }}>
            <option value="all">{t("dramaBoards.all")}</option>
            <option value="image">{t("dramaBoards.image")}</option>
            <option value="video">{t("dramaBoards.video")}</option>
            <option value="audio">{t("dramaBoards.audio")}</option>
          </Select>
        </div>
      </header>
      {referenceName !== undefined && <p className="oh-story-projection-note">{t("dramaBoards.referenceHint", { name: referenceName })}</p>}
      <div className="oh-story-media-library-grid">{library.map((version) => {
        const selected = referenceTarget !== undefined && (props.manualReferences[referenceTarget] ?? []).includes(version.id);
        const label = mediaLibraryDisplayName(props.production, version);
        const siblings = props.libraryVersions.filter((item) => item.targetId === version.targetId && mediaLibraryDisplayName(props.production, item) === label);
        return <article key={version.id}>
          <MediaPreview version={version} interactive={isAudioMediaVersion(version)} />
          <strong title={version.path ?? label}>{label}{siblings.length > 1 && ` V${String(siblings.indexOf(version) + 1)}`}</strong>
          <footer>
            {version.path !== undefined && <Button type="button" onClick={() => { props.onOpenMedia(version.path!); }}>{t("dramaBoards.openFile")}</Button>}
            {referenceName !== undefined && effectiveMediaKind(version) === "image" && <Button type="button" aria-pressed={selected}
              aria-label={t(selected ? "dramaBoards.removeReference" : "dramaBoards.addReference", { name: referenceName })}
              onClick={() => { toggleReference(version.id); }}>
              {selected ? t("dramaBoards.referenceSelected") : t("dramaBoards.useReference")}
            </Button>}
          </footer>
        </article>;
      })}</div>
    </div>
  </section>;
}

/** Scroll the card an Agent focus_target selected into view; without it the tab switches but the card stays off-screen. */
function useScrollIntoView(selectedId: string | undefined) {
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => { ref.current?.scrollIntoView({ block: "nearest" }); }, [selectedId]);
  return ref;
}

function PromptText({ label, text }: { readonly label: string; readonly text: string | undefined }) {
  const { t } = useTranslation();
  return <><strong>{label}</strong><p>{text?.trim() || t("dramaBoards.noPrompt")}</p></>;
}

export function MissingDocument({ document, documentPaths, what, onNavigate, onDiscuss, updatingPaths }: {
  readonly updatingPaths?: readonly string[] | undefined;
  readonly document: string;
  readonly documentPaths: readonly string[];
  readonly what: string;
  readonly onNavigate: (target: DramaDocumentTarget) => void;
  readonly onDiscuss?: (() => void) | undefined;
}) {
  const { t } = useTranslation();
  const present = documentPaths.includes(document);
  const fileName = document.split("/").at(-1) ?? document;
  return <div className="oh-story-production-empty">
    <strong>{t("dramaBoards.nothingToShow", { what })}</strong>
    <p>{t(present ? "dramaBoards.emptyDocument" : "dramaBoards.missingDocument", { file: fileName })}</p>
    {present
      ? <Button type="button" disabled={updatingPaths?.includes(document)} onClick={() => { onNavigate({ path: document, offset: 0, id: document }); }}>{t("dramaBoards.openDocument", { file: fileName })}</Button>
      : onDiscuss !== undefined && <Button type="button" onClick={onDiscuss}>{t("dramaBoards.discussDocument", { what })}</Button>}
  </div>;
}

function ReferenceButton({ id, production, documents, onNavigate, updatingPaths }: {
  readonly updatingPaths?: readonly string[] | undefined;
  readonly id: string;
  readonly production: DramaEpisodeProduction;
  readonly documents?: Readonly<Record<string, string>> | undefined;
  readonly onNavigate: (target: DramaDocumentTarget) => void;
}) {
  const { t } = useTranslation();
  const target = production.targets.get(id);
  const name = targetDisplayName(production, id, documents);
  return <Button type="button" title={id} disabled={target === undefined || updatingPaths?.includes(target.path)}
    onClick={(event) => { event.stopPropagation(); if (target !== undefined) onNavigate(target); }}>
    {name === id ? t("dramaBoards.linkedSource") : name}
  </Button>;
}

function VersionStrip({ targetId, versions, selectedVersionId, selections, onSelectionsChange }: {
  readonly targetId: string;
  readonly versions: readonly DramaMediaVersion[];
  readonly selectedVersionId?: string | undefined;
  readonly selections: Readonly<Record<string, string>>;
  readonly onSelectionsChange: (value: Record<string, string>) => void;
}) {
  const { t } = useTranslation();
  const selected = selectedVersionId ?? versions.find((version) => version.id === selections[targetId])?.id ?? versions.at(-1)?.id;
  return <div className="oh-story-version-strip" role="group" aria-label={t("dramaBoards.versionsFor", { name: targetId })}>
    {versions.map((version, index) => <Button type="button" key={version.id}
      aria-pressed={version.id === selected}
      aria-label={t("dramaBoards.selectVersion", { name: targetId, number: index + 1 })}
      data-selected={version.id === selected || undefined}
      onClick={(event) => { event.stopPropagation(); onSelectionsChange({ ...selections, [targetId]: version.id }); }}>
      <MediaPreview version={version} interactive={false} /><span>V{String(index + 1)}</span>
    </Button>)}
  </div>;
}
