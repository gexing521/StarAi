// Adapted from zenstory-ai/oh-story-dsh@30ed909 (MIT). See LICENSE.
import i18n from "i18next";
import { useTranslation } from "react-i18next";
import { Button, SegmentedControl, TooltipButton } from "../../../components/ui";
import { isAudioMediaVersion, type DramaMediaVersion } from "./media";
import { MediaPreview } from "../Media";
import { X as CloseIcon, Minus as MinusIcon, Plus as PlusIcon } from "lucide-react";
import { useMemo, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { DramaDocumentTarget, DramaEpisodeProduction } from "./drama-production";
import type { CanvasPoint, ProductionJob } from "./production-runtime";
import { initialReadableViewport, type CanvasViewport } from "./canvas-viewport";
import { productionCanvasEdges, productionCanvasNodes, type ProductionCanvasNode } from "./production-canvas-model";
import { nodeRects, useInfiniteCanvas } from "./use-infinite-canvas";
const INTERACTIVE_NODE_DESCENDANTS = "button, a, video, audio, input, select, textarea";
function versionsForNode(node: ProductionCanvasNode, versions: readonly DramaMediaVersion[]): DramaMediaVersion[] {
  const seen = new Set<string>();
  const result: DramaMediaVersion[] = [];
  for (const version of versions) {
    const matches = version.targetId === node.id
      || (node.groupId !== undefined && version.targetId === node.groupId)
      || (node.motionId !== undefined && version.targetId === node.motionId);
    if (!matches || seen.has(version.id)) continue;
    seen.add(version.id);
    result.push(version);
  }
  return result;
}

function selectCanvasVersion(
  node: ProductionCanvasNode,
  versions: readonly DramaMediaVersion[],
  selections: Readonly<Record<string, string>>
): DramaMediaVersion | undefined {
  const explicit = selections[node.id]
    ?? (node.groupId === undefined ? undefined : selections[node.groupId])
    ?? (node.motionId === undefined ? undefined : selections[node.motionId]);
  return versions.find((version) => version.id === explicit) ?? versions.at(-1);
}

export type CanvasNodeFilter = "all" | "pending" | "ready";

/** Decide whether a canvas node matches the lightweight status filter (non-matching nodes dim, never unmount). */
export function canvasNodeMatchesFilter(
  node: Pick<ProductionCanvasNode, "kind">,
  versions: readonly DramaMediaVersion[],
  filter: CanvasNodeFilter
): boolean {
  if (filter === "all") return true;
  if (filter === "ready") return versions.length > 0;
  return node.kind !== "story" && versions.length === 0;
}

export interface ProductionCanvasProps {
  readonly production: DramaEpisodeProduction;
  readonly selectedId: string | undefined;
  readonly canvas: Readonly<Record<string, CanvasPoint>>;
  /** Undefined until the creator pans or zooms this episode; the first view then frames the nodes. */
  readonly viewport: CanvasViewport | undefined;
  readonly onSelect: (id: string | undefined) => void;
  readonly updatingPaths?: readonly string[] | undefined;
  readonly onNavigate: (target: DramaDocumentTarget) => void;
  readonly onCanvasChange: (canvas: Record<string, CanvasPoint>) => void;
  readonly onViewportChange: (viewport: CanvasViewport) => void;
  /** Existing StarAI-owned media only. The canvas never invents generated results. */
  readonly versions?: readonly DramaMediaVersion[] | undefined;
  readonly jobs?: readonly ProductionJob[] | undefined;
  readonly selections?: Readonly<Record<string, string>> | undefined;
  readonly documents?: Readonly<Record<string, string>> | undefined;
  readonly initialFilter?: CanvasNodeFilter | undefined;
  readonly onSelectionsChange?: ((value: Record<string, string>) => void) | undefined;
  readonly onPrepare?: ((targetId: string, kind: "image" | "video", prompt: string) => void | Promise<void>) | undefined;
  readonly onWriteImagePrompts?: ((node: ProductionCanvasNode) => void | Promise<void>) | undefined;
  readonly onOpenMedia?: ((path: string) => void) | undefined;
  readonly onContinueInChat?: ((targetId: string) => void) | undefined;
}

export function ProductionCanvas(props: ProductionCanvasProps) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<CanvasNodeFilter>(props.initialFilter ?? "all");
  const nodes = useMemo(() => productionCanvasNodes(props.production, props.documents), [props.production, props.documents, i18n.language]);
  const edges = useMemo(
    () => productionCanvasEdges(props.production, new Set(nodes.map((node) => node.id))),
    [props.production, nodes]
  );
  const versions = props.versions ?? [];
  const selections = props.selections ?? {};
  const navigate = (node: ProductionCanvasNode) => {
    if (node.target !== undefined && !props.updatingPaths?.includes(node.target.path)) props.onNavigate(node.target);
  };

  const canvas = useInfiniteCanvas({
    nodes,
    positions: props.canvas,
    viewport: props.viewport,
    selectedId: props.selectedId,
    activateOnSpace: true,
    clearSelectionOnEscape: true,
    defaultViewport: (_rects, size, positions) => initialReadableViewport(nodeRects(readableNodes(nodes, props.selectedId), positions), size),
    onActivate: navigate,
    onCommit: (patch) => {
      if (patch.positions !== undefined) props.onCanvasChange(patch.positions);
      if (patch.viewport !== undefined) props.onViewportChange(patch.viewport);
      if (patch.selectedId !== undefined) props.onSelect(patch.selectedId ?? undefined);
    }
  });

  const nodeVersionsById = useMemo(
    () => new Map(nodes.map((node) => [node.id, versionsForNode(node, versions)] as const)),
    [nodes, versions]
  );
  const dimmedIds = useMemo(() => {
    const set = new Set<string>();
    if (filter === "all") return set;
    for (const node of nodes) {
      const nodeVersions = nodeVersionsById.get(node.id) ?? [];
      if (!canvasNodeMatchesFilter(node, nodeVersions, filter)) set.add(node.id);
    }
    return set;
  }, [filter, nodes, nodeVersionsById]);

  const selectedNode = nodes.find((node) => node.id === props.selectedId);
  const gridSize = 20 * canvas.viewport.zoom;

  const filterLabels = { all: t("dramaBoards.all"), pending: t("dramaBoards.pending"), ready: t("dramaBoards.generated") };
  const filterOptions = (["all", "pending", "ready"] as const).map((value) => {
    const label = filterLabels[value];
    const count = value === "all" ? nodes.length
      : nodes.filter((node) => canvasNodeMatchesFilter(node, nodeVersionsById.get(node.id) ?? [], value)).length;
    return { value, label: <span title={t("dramaBoards.filterCount", { label, count })}>{label}</span> };
  });

  return <section className="oh-story-canvas-shell" aria-label={t("dramaBoards.canvas")}>
    <div className="oh-story-canvas-toolbar">
      <div className="oh-story-canvas-help" id="oh-story-canvas-help">{t("dramaBoards.canvasHelp")}</div>
      <SegmentedControl<CanvasNodeFilter>
        className="oh-story-canvas-filter"
        role="group"
        label={t("dramaBoards.filterNodes")}
        value={filter}
        options={filterOptions}
        onChange={setFilter}
      />
      <div className="oh-story-canvas-controls">
        <TooltipButton type="button" ariaLabel={t("dramaBoards.zoomOut")} tooltip={t("dramaBoards.zoomOutHint")} onClick={canvas.zoomOut}><MinusIcon /></TooltipButton>
        <Button type="button" className="oh-canvas-zoom-readout" aria-label={t("dramaBoards.resetZoom")} title={t("dramaBoards.resetZoom")} aria-live="polite" onClick={canvas.resetZoom}>{Math.round(canvas.viewport.zoom * 100)}%</Button>
        <TooltipButton type="button" ariaLabel={t("dramaBoards.zoomIn")} tooltip={t("dramaBoards.zoomInHint")} onClick={canvas.zoomIn}><PlusIcon /></TooltipButton>
        <Button type="button" onClick={canvas.focusCurrent}>{t("drama.focus")}</Button>
        <Button type="button" title={t("dramaBoards.fitAll")} onClick={canvas.fitAll}>{t("dramaBoards.fit")}</Button>
        <span className="oh-canvas-controls-sep" aria-hidden="true" />
        <Button type="button" title={t("dramaBoards.resetLayout")} onClick={canvas.resetLayout}>{t("dramaBoards.reset")}</Button>
        {canvas.canUndoReset && <Button type="button" title={t("dramaBoards.restoreLayout")} onClick={canvas.undoResetLayout}>{t("dramaBoards.undoReset")}</Button>}
      </div>
    </div>
    <div
      ref={canvas.viewportRef}
      className="oh-story-canvas-viewport"
      data-map={canvas.viewport.zoom < .7 || undefined}
      role="application"
      aria-roledescription={t("dramaBoards.canvasRole")}
      aria-label={t("dramaBoards.viewport")}
      aria-describedby="oh-story-canvas-help"
      tabIndex={0}
      data-panning={canvas.panning || undefined}
      style={{ backgroundPosition: `${String(canvas.viewport.x)}px ${String(canvas.viewport.y)}px`, backgroundSize: `${String(gridSize)}px ${String(gridSize)}px` }}
      onPointerDown={canvas.startPan}
      onKeyDown={canvas.onViewportKeyDown}
    >
      <div className="oh-story-canvas" style={{ transform: `translate(${String(canvas.viewport.x)}px, ${String(canvas.viewport.y)}px) scale(${String(canvas.viewport.zoom)})` }}>
        <CanvasGroupLabels nodes={nodes} />
        <svg aria-hidden="true">{edges.map((edge) => {
          const from = nodes.find((node) => node.id === edge.from);
          const to = nodes.find((node) => node.id === edge.to);
          const a = from === undefined ? undefined : canvas.positions[from.id];
          const b = to === undefined ? undefined : canvas.positions[to.id];
          if (a === undefined || b === undefined || from === undefined || to === undefined) return null;
          const y1 = a.y + from.height / 2;
          const y2 = b.y + to.height / 2;
          const x1 = a.x + from.width;
          const bend = Math.max(60, Math.abs(b.x - x1) / 2);
          const active = edge.to === props.selectedId || edge.from === props.selectedId;
          const edgeDimmed = dimmedIds.has(edge.from) || dimmedIds.has(edge.to);
          return <g data-edge-kind={edge.kind} data-dimmed={edgeDimmed ? "true" : undefined} key={`${edge.kind}:${edge.from}:${edge.to}`}>
            <path className="oh-story-canvas-edge" data-active={active || undefined} d={`M ${String(x1)} ${String(y1)} C ${String(x1 + bend)} ${String(y1)}, ${String(b.x - bend)} ${String(y2)}, ${String(b.x)} ${String(y2)}`} />
            <text className="oh-story-canvas-edge-label" data-active={active || undefined} x={(x1 + b.x) / 2} y={(y1 + y2) / 2 - 7}>{edge.label}</text>
          </g>;
        })}</svg>
        {nodes.map((node) => <CanvasNodeCard
          key={node.id}
          node={node}
          point={canvas.positions[node.id] ?? node.initial}
          selected={node.id === props.selectedId}
          dragging={canvas.draggingId === node.id}
          dimmed={dimmedIds.has(node.id)}
          relations={edges.filter((edge) => edge.from === node.id || edge.to === node.id).length}
          versions={nodeVersionsById.get(node.id) ?? []}
          job={props.jobs?.findLast((job) => (
            job.targetId === node.id
            || (node.groupId !== undefined && job.targetId === node.groupId)
            || (node.motionId !== undefined && job.targetId === node.motionId)
          ))}
          selections={selections}
          onSelectionsChange={props.onSelectionsChange}
          onPrepare={props.onPrepare === undefined ? undefined : (targetId, kind, prompt) => {
            props.onSelect(node.id);
            return props.onPrepare?.(targetId, kind, prompt);
          }}
          onWriteImagePrompts={props.onWriteImagePrompts === undefined ? undefined : (target) => {
            props.onSelect(target.id);
            return props.onWriteImagePrompts?.(target);
          }}
          onContinueInChat={props.onContinueInChat}
          onOpenMedia={props.onOpenMedia}
          onKeyDown={canvas.onNodeKeyDown}
          onPointerDown={canvas.startDrag}
          onNavigate={navigate}
        />)}
      </div>
      {filter !== "all" && nodes.length > 0 && dimmedIds.size === nodes.length && <div className="oh-canvas-filter-empty" role="status">
        <span>{t("dramaBoards.noMatchingNodes")}</span>
        <Button type="button" onClick={() => { setFilter("all"); }}>{t("dramaBoards.showAll")}</Button>
      </div>}
    </div>
    {selectedNode !== undefined && <div className="oh-story-canvas-context" aria-live="polite">
      <strong>{selectedNode.title}</strong>
      {selectedNode.target !== undefined && <Button type="button" disabled={props.updatingPaths?.includes(selectedNode.target.path)} onClick={() => { navigate(selectedNode); }}>{t("dramaBoards.openSource")}</Button>}
      {props.onContinueInChat !== undefined && <Button type="button" onClick={() => { props.onContinueInChat?.(selectedNode.id); }}>{t("dramaBoards.continueInChat")}</Button>}
      <TooltipButton type="button" ariaLabel={t("dramaBoards.deselect")} tooltip={t("dramaBoards.deselectHint")} onClick={() => { props.onSelect(undefined); }}><CloseIcon /></TooltipButton>
    </div>}
  </section>;
}

function CanvasNodeCard(props: {
  readonly node: ProductionCanvasNode;
  readonly point: CanvasPoint;
  readonly selected: boolean;
  readonly dragging: boolean;
  readonly dimmed: boolean;
  readonly relations: number;
  readonly versions: readonly DramaMediaVersion[];
  readonly job: ProductionJob | undefined;
  readonly selections: Readonly<Record<string, string>>;
  readonly onSelectionsChange?: ((value: Record<string, string>) => void) | undefined;
  readonly onPrepare?: ProductionCanvasProps["onPrepare"];
  readonly onWriteImagePrompts?: ProductionCanvasProps["onWriteImagePrompts"];
  readonly onContinueInChat?: ProductionCanvasProps["onContinueInChat"];
  readonly onOpenMedia?: ProductionCanvasProps["onOpenMedia"];
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLElement>, node: ProductionCanvasNode) => void;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>, id: string) => void;
  readonly onNavigate: (node: ProductionCanvasNode) => void;
}) {
  const { t } = useTranslation();
  const relations = t("dramaBoards.relationCount", { count: props.relations });
  const selectedVersion = selectCanvasVersion(props.node, props.versions, props.selections);
  const hasImageVersion = props.versions.some((version) => !isAudioMediaVersion(version) && version.kind === "image");
  const hasVideoVersion = props.versions.some((version) => !isAudioMediaVersion(version) && version.kind === "video");
  const canWriteImagePrompts = props.node.needsImagePrompt === true && (props.onWriteImagePrompts !== undefined || props.onContinueInChat !== undefined);
  return <article
    className="oh-story-canvas-node"
    tabIndex={0}
    role="group"
    aria-label={t("dramaBoards.nodeLabel", { kind: kindLabel(props.node.kind), name: props.node.title, relations })}
    title={t("dramaBoards.sourceEntry", { id: props.node.id })}
    data-node-type={props.node.kind}
    data-selected={props.selected || undefined}
    data-dragging={props.dragging || undefined}
    data-dimmed={props.dimmed ? "true" : undefined}
    style={{ left: props.point.x, top: props.point.y, width: props.node.width }}
    onKeyDown={(event) => {
      if (event.target !== event.currentTarget) return;
      props.onKeyDown(event, props.node);
    }}
    onPointerDown={(event) => { props.onPointerDown(event, props.node.id); }}
    onDoubleClick={(event) => {
      if (event.target instanceof Element && event.target.closest(INTERACTIVE_NODE_DESCENDANTS) !== null) return;
      props.onNavigate(props.node);
    }}
  >
    <header className="oh-story-canvas-node-head" title={relations}><div><small>{props.node.eyebrow}</small><strong>{props.node.title}</strong></div>
    </header>
    {props.node.kind !== "story" && <div className="oh-story-canvas-node-media">
      {selectedVersion === undefined
        ? <div className="oh-story-canvas-node-placeholder" aria-hidden="true">{props.node.kind === "shot" ? t("dramaBoards.pendingVisual") : t("dramaBoards.pendingAsset")}</div>
        : <MediaPreview version={selectedVersion} interactive />}
    </div>}
    <div className="oh-story-canvas-node-copy">{props.node.description !== undefined && <p>{props.node.description}</p>}</div>
    <div className="oh-story-canvas-node-meta">
      <span className="oh-story-status-chip" data-status={canvasNodeStatusTone(props.node, selectedVersion, props.job)}>
        <i aria-hidden />{canvasNodeStatus(props.node, selectedVersion, props.job)}
      </span>
      {props.versions.length > 0 && <span>{t("dramaBoards.versionCount", { count: props.versions.length })}</span>}
    </div>
    {props.versions.length > 1 && <div className="oh-story-canvas-node-versions" role="group" aria-label={t("dramaBoards.versionsFor", { name: props.node.title })} onPointerDown={stopPointer}>{props.versions.map((version, index) => <Button
      type="button"
      key={version.id}
      aria-label={t("dramaBoards.selectVersion", { name: props.node.title, number: index + 1 })}
      aria-pressed={version.id === selectedVersion?.id}
      data-selected={version.id === selectedVersion?.id || undefined}
      onPointerDown={stopPointer}
      onClick={(event) => { event.stopPropagation(); props.onSelectionsChange?.({ ...props.selections, [props.node.id]: version.id }); }}
    ><MediaPreview version={version} interactive={false} /><span className="oh-story-canvas-version-badge">V{String(index + 1)}</span></Button>)}</div>}
    <footer className="oh-story-canvas-node-actions">
      {canWriteImagePrompts
        ? <Button type="button" onPointerDown={stopPointer} onClick={(event) => {
            event.stopPropagation();
            if (props.onWriteImagePrompts !== undefined) void props.onWriteImagePrompts(props.node);
            else props.onContinueInChat?.(props.node.id);
          }}>{t("dramaBoards.writeImagePrompt")}</Button>
        : props.node.prompt !== undefined && props.onPrepare !== undefined && <Button type="button" onPointerDown={stopPointer}
            onClick={(event) => { event.stopPropagation(); void props.onPrepare?.(props.node.id, "image", props.node.prompt!); }}>
            {props.node.kind === "shot"
              ? (hasImageVersion ? t("dramaBoards.regenerateKeyframe") : t("dramaBoards.generateKeyframe"))
              : (hasImageVersion ? t("dramaBoards.regenerate") : t("dramaBoards.generateAsset"))}
          </Button>}
      {props.node.videoPrompt !== undefined && props.onPrepare !== undefined && <Button type="button" onPointerDown={stopPointer}
        onClick={(event) => { event.stopPropagation(); void props.onPrepare?.(props.node.videoTargetId ?? props.node.groupId ?? props.node.motionId ?? props.node.id, "video", props.node.videoPrompt!); }}>
        {hasVideoVersion ? t("dramaBoards.regenerateVideo") : t("dramaBoards.generateVideo")}
      </Button>}
      {selectedVersion?.path !== undefined && props.onOpenMedia !== undefined && <Button type="button" onPointerDown={stopPointer}
        onClick={(event) => { event.stopPropagation(); props.onOpenMedia?.(selectedVersion.path!); }}>
        {t("dramaBoards.openFile")}
      </Button>}
    </footer>
  </article>;
}

function CanvasGroupLabels({ nodes }: { readonly nodes: readonly ProductionCanvasNode[] }) {
  const labels = (["story", "asset", "shot"] as const).flatMap((kind) => {
    const group = nodes.filter((node) => node.kind === kind);
    if (group.length === 0) return [];
    return [{ kind, x: Math.min(...group.map((node) => node.initial.x)), y: Math.min(...group.map((node) => node.initial.y)) - 34 }];
  });
  return <>{labels.map((label) => <div className="oh-story-canvas-group-label" data-group={label.kind} key={label.kind} style={{ left: label.x, top: label.y }}>{kindLabel(label.kind)}</div>)}</>;
}

export function canvasNodeStatusTone(
  node: ProductionCanvasNode,
  version: DramaMediaVersion | undefined,
  job?: ProductionJob
): "ready" | "working" | "warning" | "error" | "idle" {
  if (job !== undefined) {
    if (job.status === "failed") return "error";
    if (job.status === "dispatched_unknown" || job.status === "canceled") return "warning";
    if (job.status === "awaiting_confirmation" || job.status === "pending" || job.status === "running") return "working";
  }
  if (version !== undefined) return "ready";
  if (node.needsImagePrompt === true) return "warning";
  return "idle";
}

export function canvasNodeStatus(node: ProductionCanvasNode, version: DramaMediaVersion | undefined, job?: ProductionJob): string {
  if (job !== undefined) {
    if (job.status === "awaiting_confirmation") return i18n.t("dramaBoards.awaitingConfirmation");
    if (job.status === "pending") return i18n.t("dramaBoards.queued");
    if (job.status === "running") return i18n.t("dramaBoards.generating");
    if (job.status === "dispatched_unknown") return i18n.t("dramaBoards.checkResult");
    if (job.status === "failed") return i18n.t("dramaBoards.failed");
    if (job.status === "canceled") return i18n.t("dramaBoards.canceled");
  }
  if (version !== undefined) {
    if (isAudioMediaVersion(version)) return i18n.t("dramaBoards.audioReady");
    return version.kind === "video" ? i18n.t("dramaBoards.videoReady") : i18n.t("dramaBoards.visualReady");
  }
  if (node.kind === "story") return i18n.t("dramaBoards.fromScript");
  if (node.needsImagePrompt === true) return i18n.t("dramaBoards.needsImagePrompt");
  return node.kind === "shot" ? i18n.t("dramaBoards.waitingForVisual") : i18n.t("dramaBoards.waitingForAsset");
}

function readableNodes(nodes: readonly ProductionCanvasNode[], id?: string): ProductionCanvasNode[] {
  const focus = nodes.find(node => node.id === id) ?? nodes.find(node => node.kind === "shot") ?? nodes[0];
  return focus ? [focus] : [];
}

function kindLabel(kind: ProductionCanvasNode["kind"]): string {
  if (kind === "story") return i18n.t("dramaBoards.storyGroup");
  if (kind === "asset") return i18n.t("dramaBoards.assetGroup");
  return i18n.t("dramaBoards.shotGroup");
}

function stopPointer(event: ReactPointerEvent<HTMLElement>) {
  event.stopPropagation();
}
