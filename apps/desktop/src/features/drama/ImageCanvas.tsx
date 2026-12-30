import { useEffect, useMemo, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { canvasModel, formatStarAiMediaPrice, type CanvasAction, type CanvasEdge } from "@pi-desktop/shared";
import {
  Clapperboard, Columns3, Expand, FilePlus2, Grid2x2, LayoutDashboard, Link2, Maximize,
  MessageSquarePlus, Minus, Network, Pencil, Plus, RefreshCw, Rows3, Trash2, Undo2, Upload, X,
} from "lucide-react";
import { Button, TooltipButton } from "../../components/ui";
import { useAppStore } from "../../stores/app-store";
import { useStudio } from "./studio-layout";
import { StudioSettings } from "./StudioSettings";
import { MediaPreview, MediaSession, ProjectImage } from "./Media";
import { useInfiniteCanvas } from "./oh-story/use-infinite-canvas";
import { initialReadableViewport, screenToWorld } from "./oh-story/canvas-viewport";
import { CANVAS_CARD_H, CANVAS_CARD_W, freshCardId, vacantAt, type Card } from "./canvas-graph";
import { extractCanvasTransfer, hasComposerFileDrag, pickCanvasImportToken } from "./canvas-transfer";
import { CardEditorDialog, CardKindIcon, MediaLightboxDialog, type CardDraftEditorState } from "./CanvasInspector";
import type { ImageBoard } from "./image-board";
import "./image-canvas.css";

const CARD_W = CANVAS_CARD_W;
const CARD_H = CANVAS_CARD_H;

type PortSide = "top" | "bottom" | "left" | "right";

type RenderedEdge = {
  key: string;
  d: string;
  x1: number;
  y1: number;
  mx: number;
  my: number;
  active: boolean;
  flowing: boolean;
  orderBadge?: number;
};

function selectPortSides(a: { x: number; y: number }, b: { x: number; y: number }): [PortSide, PortSide] {
  const acx = a.x + CARD_W / 2;
  const bcx = b.x + CARD_W / 2;
  const gapDown = b.y - (a.y + CARD_H);
  const gapUp = a.y - (b.y + CARD_H);
  const gapRight = b.x - (a.x + CARD_W);
  const gapLeft = a.x - (b.x + CARD_W);
  const horizontalGap = Math.max(gapRight, gapLeft);

  if (gapDown >= 12 && horizontalGap < CARD_W * 0.78) return ["bottom", "top"];
  if (gapUp >= 12 && horizontalGap < CARD_W * 0.78) return ["top", "bottom"];
  if (gapRight >= 16) return ["right", "left"];
  if (gapLeft >= 16) return ["left", "right"];
  const dx = bcx - acx;
  const dy = b.y + CARD_H / 2 - (a.y + CARD_H / 2);
  if (Math.abs(dy) >= Math.abs(dx)) return dy >= 0 ? ["bottom", "top"] : ["top", "bottom"];
  return dx >= 0 ? ["right", "left"] : ["left", "right"];
}

function portPoint(rect: { x: number; y: number }, side: PortSide, offset: number, inset: number) {
  const cx = rect.x + CARD_W / 2;
  const cy = rect.y + CARD_H / 2;
  if (side === "bottom") return { x: cx + offset, y: rect.y + CARD_H + inset };
  if (side === "top") return { x: cx + offset, y: rect.y - inset };
  if (side === "right") return { x: rect.x + CARD_W + inset, y: cy + offset };
  return { x: rect.x - inset, y: cy + offset };
}

function buildRenderedEdges(
  edges: readonly CanvasEdge[],
  positions: Readonly<Record<string, { x: number; y: number }>>,
  nodesById: ReadonlyMap<string, Card>,
  activeNodeIds: ReadonlySet<string>,
): RenderedEdge[] {
  type Draft = {
    index: number;
    from: string;
    to: string;
    a: { x: number; y: number };
    b: { x: number; y: number };
    fromSide: PortSide;
    toSide: PortSide;
  };
  const drafts: Draft[] = [];
  const portBuckets = new Map<string, { edgeIdx: number; role: "from" | "to"; partnerCoord: number }[]>();

  const registerPort = (nodeId: string, side: PortSide, edgeIdx: number, role: "from" | "to", partner: { x: number; y: number }) => {
    const key = `${nodeId}:${side}`;
    const partnerCoord = side === "top" || side === "bottom" ? partner.x + CARD_W / 2 : partner.y + CARD_H / 2;
    const list = portBuckets.get(key) ?? [];
    list.push({ edgeIdx, role, partnerCoord });
    portBuckets.set(key, list);
  };

  edges.forEach(({ from, to }, index) => {
    const a = positions[from];
    const b = positions[to];
    if (!a || !b) return;
    const [fromSide, toSide] = selectPortSides(a, b);
    drafts.push({ index, from, to, a, b, fromSide, toSide });
    registerPort(from, fromSide, index, "from", b);
    registerPort(to, toSide, index, "to", a);
  });

  const offsets = new Map<string, number>();
  for (const [bucketKey, entries] of portBuckets) {
    const side = bucketKey.split(":")[1] as PortSide;
    entries.sort((l, r) => (l.partnerCoord !== r.partnerCoord ? l.partnerCoord - r.partnerCoord : l.edgeIdx - r.edgeIdx));
    const count = entries.length;
    const maxSpread = side === "top" || side === "bottom" ? 196 : 124;
    const step = count <= 1 ? 0 : Math.min(34, maxSpread / count);
    entries.forEach((entry, slot) => {
      offsets.set(`${entry.edgeIdx}:${entry.role}`, Math.round((slot - (count - 1) / 2) * step));
    });
  }

  const incomingCounts = new Map<string, number>();
  for (const d of drafts) incomingCounts.set(d.to, (incomingCounts.get(d.to) ?? 0) + 1);

  return drafts.map(draft => {
    const fromOffset = offsets.get(`${draft.index}:from`) ?? 0;
    const toOffset = offsets.get(`${draft.index}:to`) ?? 0;
    const p1 = portPoint(draft.a, draft.fromSide, fromOffset, 0);
    const p2 = portPoint(draft.b, draft.toSide, toOffset, 4);
    const dx = Math.abs(p2.x - p1.x);
    const dy = Math.abs(p2.y - p1.y);
    const vertical = draft.fromSide === "top" || draft.fromSide === "bottom";
    const span = vertical ? Math.max(dy, dx * 0.36) : Math.max(dx, dy * 0.36);
    const bend = Math.round(Math.max(42, Math.min(168, span * 0.5)));

    const cx1 = draft.fromSide === "right" ? p1.x + bend : draft.fromSide === "left" ? p1.x - bend : p1.x;
    const cy1 = draft.fromSide === "bottom" ? p1.y + bend : draft.fromSide === "top" ? p1.y - bend : p1.y;
    const cx2 = draft.toSide === "left" ? p2.x - bend : draft.toSide === "right" ? p2.x + bend : p2.x;
    const cy2 = draft.toSide === "top" ? p2.y - bend : draft.toSide === "bottom" ? p2.y + bend : p2.y;

    const targetNode = nodesById.get(draft.to);
    const active = activeNodeIds.has(draft.from) || activeNodeIds.has(draft.to);
    const flowing = targetNode?.status === "running" || targetNode?.status === "queued";
    const mx = Math.round(0.125 * p1.x + 0.375 * cx1 + 0.375 * cx2 + 0.125 * p2.x);
    const my = Math.round(0.125 * p1.y + 0.375 * cy1 + 0.375 * cy2 + 0.125 * p2.y);

    let orderBadge: number | undefined;
    if (active && (incomingCounts.get(draft.to) ?? 0) >= 2) {
      const explicitIdx = targetNode?.job?.sources?.indexOf(draft.from) ?? -1;
      orderBadge = explicitIdx >= 0 ? explicitIdx + 1 : undefined;
    }

    return {
      key: `${draft.from}:${draft.to}:${draft.index}`,
      d: `M ${p1.x} ${p1.y} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${p2.x} ${p2.y}`,
      x1: p1.x,
      y1: p1.y,
      mx,
      my,
      active,
      flowing,
      orderBadge,
    };
  });
}

function cardFooterSummary(node: Card, readyLabel: string): string {
  if (node.job?.prompt) return node.job.prompt;
  if (node.text) return `${Array.from(node.text).length} chars`;
  if (node.path) {
    const base = node.path.split("/").pop() ?? "";
    if (/^(?:image|video|voice|music)-\d{13}-[0-9a-f-]{36}\./iu.test(base)) return readyLabel;
    return base;
  }
  return "";
}

function formatElapsed(startedAt?: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - (startedAt ?? Date.now())) / 1000));
  const mins = String(Math.floor(seconds / 60)).padStart(2, "0");
  const secs = String(seconds % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}

function GeneratingStatus({ node }: { node: Card }) {
  const { t } = useTranslation();
  const [, setTick] = useState(0);
  useEffect(() => {
    if (node.status !== "running") return;
    const timer = window.setInterval(() => setTick(n => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [node.status]);

  const meta = [
    node.job?.model,
    node.job?.seconds ? `${node.job.seconds}s` : undefined,
    node.job?.ratio,
    typeof node.cost === "number" ? formatStarAiMediaPrice(node.cost) : undefined,
  ].filter(Boolean).join(" · ");

  return (
    <div className="canvas-card-status" role="status">
      {node.status === "running" ? (
        <span className="canvas-spinner" aria-hidden />
      ) : (
        <span className="canvas-queue-dot" aria-hidden />
      )}
      <div className="canvas-status-copy">
        <strong>{t(node.status === "running" ? "drama.generating" : "drama.status.pending")}</strong>
        {meta && <small>{meta}</small>}
      </div>
      {node.status === "running" && node.startedAt && (
        <span className="canvas-elapsed">{formatElapsed(node.startedAt)}</span>
      )}
    </div>
  );
}

function Contents({ node, retry, retryModel, busy }: { node: Card; retry: () => void; retryModel?: string; busy: boolean }) {
  const { t } = useTranslation();
  if (node.problem) return <div className="canvas-card-alert" role="alert">
    <p>{node.reason || t(node.problem === "failed" ? "drama.failedImage" : `drama.problem.${node.problem}`)}</p>
    {node.job && <Button size="sm" disabled={busy} onClick={retry}>
      {t("drama.retryImage")} · {retryModel ?? node.job.model}
    </Button>}
  </div>;
  if (node.text) return <p className="canvas-writing" data-canvas-scroll>{node.text}</p>;
  if (node.path) {
    const version = { id: node.id, targetId: node.id, path: node.path };
    if (node.kind === "image") {
      return (
        <div className="canvas-media-frame">
          <ProjectImage version={{ ...version, kind: "image" }} alt={node.title} draggable={false} />
        </div>
      );
    }
    return (
      <div className="canvas-media-frame" data-media={node.kind}>
        <MediaPreview version={{ ...version, kind: node.kind === "video" ? "video" : "audio" }} />
      </div>
    );
  }
  return <GeneratingStatus node={node} />;
}

export function ImageCanvas({ board }: { board: ImageBoard }) {
  const { t } = useTranslation();
  const studio = useStudio()!;
  const state = useStore(board.store);
  const [editor, setEditor] = useState<CardDraftEditorState>();
  const [inspectId, setInspectId] = useState<string>();
  const [hoveredId, setHoveredId] = useState<string>();
  const [dropping, setDropping] = useState(false);

  useEffect(() => { void board.ensureLoaded(); }, [board]);
  const { reveal } = studio;

  const nodes = state.nodes.map(node => ({ ...node, width: CARD_W, height: CARD_H, initial: { x: node.x, y: node.y } }));
  const nodesById = useMemo(() => new Map(state.nodes.map(n => [n.id, n])), [state.nodes]);
  const busy = state.loading || !!state.pending || !!state.importing;
  const select = (id: string, extend = false) => board.update(s => ({
    selection: !extend ? [id] : s.selection.includes(id) ? s.selection.filter(item => item !== id) : [...s.selection, id],
  }));
  const referenceInChat = (ids?: string[]) => {
    if (ids) board.update({ selection: ids });
    reveal(true);
  };
  const openEditorForCard = (node: Card) => {
    if (node.text !== undefined && (node.kind === "text" || node.kind === "shot")) {
      setEditor({ mode: "edit", id: node.id, kind: node.kind, title: node.title, text: node.text });
    } else if (node.path) {
      setInspectId(node.id);
    } else {
      referenceInChat([node.id]);
    }
  };

  const canvas = useInfiniteCanvas({
    nodes,
    positions: Object.fromEntries(nodes.map(n => [n.id, n.initial])),
    viewport: state.viewport,
    selectedId: state.selection.at(-1),
    selectedIds: state.selection,
    canMove: !busy && !state.error,
    clearSelectionOnEscape: true,
    onActivate: openEditorForCard,
    defaultViewport: (rects, size) => initialReadableViewport(rects.slice(-1), size),
    onCommit: board.commit,
  });
  const { x, y, zoom } = canvas.viewport;

  const activeNodeIds = useMemo(() => {
    const set = new Set(state.selection);
    if (hoveredId) set.add(hoveredId);
    return set;
  }, [hoveredId, state.selection]);

  const renderedEdges = useMemo(
    () => buildRenderedEdges(state.edges, canvas.positions, nodesById, activeNodeIds),
    [activeNodeIds, canvas.positions, nodesById, state.edges],
  );

  const viewportCenterAnchor = () => {
    const el = canvas.viewportRef.current;
    if (!el || !el.clientWidth || !el.clientHeight) return vacantAt(state.nodes);
    const center = screenToWorld(canvas.viewport, { x: el.clientWidth / 2 - CARD_W / 2, y: el.clientHeight / 2 - CARD_H / 2 });
    return vacantAt(state.nodes, center.x, center.y);
  };

  const startCreateCard = (kind: "text" | "shot") => {
    if (busy || state.error) return;
    const count = state.nodes.filter(n => n.kind === kind).length + 1;
    const defaultTitle = `${t(`drama.card.${kind}`)} ${String(count).padStart(2, "0")}`;
    setEditor({ mode: "create", kind, title: defaultTitle, text: "", anchor: viewportCenterAnchor() });
  };

  const handleImportClick = async () => {
    if (busy || state.error) return;
    const token = await pickCanvasImportToken();
    if (token) await board.importFiles({ token }, { target: "canvas", anchor: viewportCenterAnchor() });
  };

  const handleTidyLayout = () => {
    if (busy || state.error) return;
    board.tidyLayout();
    window.requestAnimationFrame(() => canvas.fitAll());
  };

  const handleCanvasDrop = async (event: DragEvent<HTMLDivElement>) => {
    if (!hasComposerFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    setDropping(false);
    if (busy || state.error) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const world = screenToWorld(canvas.viewport, {
      x: event.clientX - rect.left - CARD_W / 2,
      y: event.clientY - rect.top - CARD_H / 2,
    });
    const transfer = await extractCanvasTransfer(event.dataTransfer);
    if (transfer) await board.importFiles(transfer, { target: "canvas", anchor: world });
  };

  const removeSelected = (ids = state.selection) => {
    if (!ids.length || busy || state.error) return;
    board.applyLocal([{ op: "remove", ids }], studio.choices.binding);
  };

  const connectSelectedChain = () => {
    if (state.selection.length < 2 || busy || state.error) return;
    const pairs: [string, string][] = [];
    for (let i = 0; i < state.selection.length - 1; i++) {
      pairs.push([state.selection[i]!, state.selection[i + 1]!]);
    }
    const allConnected = pairs.every(([from, to]) => state.edges.some(e => e.from === from && e.to === to));
    const actions: CanvasAction[] = pairs
      .filter(([from, to]) => allConnected || !state.edges.some(e => e.from === from && e.to === to))
      .map(([from, to]) => ({ op: allConnected ? "disconnect" : "connect", from, to }));
    if (actions.length) board.applyLocal(actions, studio.choices.binding);
  };

  const inspectedNode = inspectId ? state.nodes.find(n => n.id === inspectId && n.path) : undefined;
  const selectedNodes = state.nodes.filter(n => state.selection.includes(n.id));
  const primarySelected = selectedNodes.length === 1 ? selectedNodes[0] : undefined;

  return <MediaSession.Provider value={board.sessionId}>
    <section className="drama-studio image-studio" aria-label={t("drama.imageBoard")}>
      <header className="drama-toolbar">
        <Button className="canvas-episodes" size="sm" variant="ghost" disabled={busy} onClick={() => board.update({ episodes: true })}>
          {t("drama.episodes")}
        </Button>
        <div className="canvas-toolbar-actions" role="group" aria-label={t("drama.creation")}>
          <Button size="sm" variant="ghost" disabled={busy || !!state.error} onClick={() => startCreateCard("text")}>
            <FilePlus2 size={14} aria-hidden />{t("drama.addText")}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy || !!state.error} onClick={() => startCreateCard("shot")}>
            <Clapperboard size={14} aria-hidden />{t("drama.addShot")}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy || !!state.error} onClick={() => void handleImportClick()}>
            <Upload size={14} aria-hidden />{t("drama.importMedia")}
          </Button>
          <TooltipButton
            tooltip={t("drama.tidyLayout")}
            ariaLabel={t("drama.tidyLayout")}
            disabled={nodes.length < 2 || busy || !!state.error}
            onClick={handleTidyLayout}
          >
            <Network size={14} />
          </TooltipButton>
          <TooltipButton tooltip={t("drama.undo")} ariaLabel={t("drama.undo")} disabled={!state.canUndo || busy || !!state.error}
            onClick={() => board.undo()}><Undo2 size={14} /></TooltipButton>
        </div>
        <span className="canvas-toolbar-count">{nodes.length ? t("drama.targets", { total: nodes.length }) : null}</span>
        <TooltipButton tooltip={t("drama.refresh")} ariaLabel={t("drama.refresh")} disabled={busy} onClick={() => void board.restore()}>
          <RefreshCw size={14} />
        </TooltipButton>
        <StudioSettings />
      </header>
      {state.error && <p className="drama-feedback" role="alert">{t(`drama.boardError.${state.error}`)}</p>}
      {state.notice && !state.error && (
        <div className="drama-feedback canvas-notice" role="status">
          <span>{state.notice}</span>
          <Button size="sm" variant="ghost" onClick={() => board.update({ notice: undefined })}><X size={13} /></Button>
        </div>
      )}
      <div
        className="image-plane"
        ref={canvas.viewportRef}
        tabIndex={0}
        aria-label={t("drama.imageBoard")}
        role="application"
        data-panning={canvas.panning || canvas.spacePanning || undefined}
        data-dropping={dropping || undefined}
        style={{ backgroundPosition: `${x}px ${y}px`, backgroundSize: `${Math.max(10, 24 * zoom)}px ${Math.max(10, 24 * zoom)}px` }}
        onPointerDown={canvas.startPan}
        onDragEnter={event => {
          if (!hasComposerFileDrag(event.dataTransfer)) return;
          event.preventDefault();
          if (!busy && !state.error) setDropping(true);
        }}
        onDragOver={event => {
          if (!hasComposerFileDrag(event.dataTransfer)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = busy || state.error ? "none" : "copy";
          if (!busy && !state.error) setDropping(true);
        }}
        onDragLeave={event => {
          const next = event.relatedTarget;
          if (next instanceof Node && event.currentTarget.contains(next)) return;
          setDropping(false);
        }}
        onDrop={event => void handleCanvasDrop(event)}
        onKeyDown={event => {
          const mod = event.metaKey || event.ctrlKey;
          if (mod && event.key.toLowerCase() === "z" && !event.shiftKey) {
            event.preventDefault();
            board.undo();
            return;
          }
          if (mod && event.key.toLowerCase() === "a") {
            event.preventDefault();
            board.update({ selection: state.nodes.map(n => n.id) });
            return;
          }
          if ((event.key === "Delete" || event.key === "Backspace") && state.selection.length && !busy && !state.error) {
            event.preventDefault();
            removeSelected();
            return;
          }
          canvas.onViewportKeyDown(event);
        }}
      >
        {dropping && (
          <div className="canvas-drop-overlay" aria-hidden>
            <Upload size={26} />
            <strong>{t("drama.dropToCanvas")}</strong>
            <small>{t("drama.dropFormats")}</small>
          </div>
        )}
        {!nodes.length && !state.error && <div className="image-start">
          <LayoutDashboard size={32} strokeWidth={1.5} />
          <p>{state.loading ? t("common.loading") : t("drama.boardHint")}</p>
          <div className="image-start-actions">
            <Button variant="primary" disabled={state.loading} onClick={() => reveal(true)}>{t("drama.write")}</Button>
            <Button disabled={state.loading} onClick={() => void handleImportClick()}>
              <Upload size={14} aria-hidden />{t("drama.importMedia")}
            </Button>
          </div>
        </div>}
        <div className="image-world" style={{ transform: `translate(${x}px,${y}px) scale(${zoom})` }}>
          <svg className="canvas-edges" aria-hidden="true" width="1" height="1">
            <defs>
              <marker id="canvas-edge-arrow" viewBox="0 0 10 10" refX="7.5" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
                <path d="M 1.5 2 L 8 5 L 1.5 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </marker>
              <marker id="canvas-edge-arrow-active" viewBox="0 0 10 10" refX="7.5" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
                <path d="M 1.5 2 L 8 5 L 1.5 8" fill="none" stroke="var(--ds-accent)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </marker>
            </defs>
            {renderedEdges.map(edge => (
              <g key={edge.key} className="canvas-edge-group" data-active={edge.active || undefined} data-flowing={edge.flowing || undefined}>
                {edge.active && <path className="canvas-edge-halo" d={edge.d} />}
                <path
                  className="canvas-edge-path"
                  d={edge.d}
                  data-active={edge.active || undefined}
                  data-flowing={edge.flowing || undefined}
                  markerEnd={edge.active ? "url(#canvas-edge-arrow-active)" : "url(#canvas-edge-arrow)"}
                />
                <circle className="canvas-edge-port" cx={edge.x1} cy={edge.y1} r="2.75" />
                {edge.orderBadge !== undefined && (
                  <g className="canvas-edge-badge" transform={`translate(${edge.mx}, ${edge.my})`}>
                    <circle r="9" />
                    <text textAnchor="middle" dominantBaseline="central">{edge.orderBadge}</text>
                  </g>
                )}
              </g>
            ))}
          </svg>
          {nodes.map((node, index) => {
            const point = canvas.positions[node.id] ?? node.initial;
            const binding = studio.choices.binding;
            const retryModel = binding && node.job ? canvasModel(node.job.kind, binding) : node.job?.model;
            return <article
              key={node.id}
              data-selected={state.selection.includes(node.id) || undefined}
              data-status={node.status}
              data-kind={node.kind}
              tabIndex={0}
              aria-label={node.title}
              style={{ left: point.x, top: point.y, width: node.width, height: node.height }}
              onPointerEnter={() => setHoveredId(node.id)}
              onPointerLeave={() => setHoveredId(cur => (cur === node.id ? undefined : cur))}
              onPointerDown={e => {
                if (e.shiftKey || e.metaKey || e.ctrlKey) { e.stopPropagation(); select(node.id, true); }
                else if (!state.error) canvas.startDrag(e, node.id);
              }}
              onDoubleClick={e => { if (!(e.target as Element).closest("button,video,audio")) openEditorForCard(node); }}
              onKeyDown={e => {
                if (e.target === e.currentTarget && e.key === " ") { e.preventDefault(); select(node.id, e.shiftKey); }
                else if (e.target === e.currentTarget && (e.key === "Delete" || e.key === "Backspace") && !busy && !state.error) {
                  e.preventDefault();
                  e.stopPropagation();
                  removeSelected(state.selection.includes(node.id) ? state.selection : [node.id]);
                } else canvas.onNodeKeyDown(e, node);
              }}
            >
              <header>
                <span className="canvas-card-heading">
                  <CardKindIcon kind={node.kind} size={14} />
                  <strong title={node.title}>{node.title}</strong>
                </span>
                <span className="canvas-card-head-right">
                  {node.job?.seconds ? <span className="canvas-card-spec">{node.job.seconds}s</span> : null}
                  <span className="canvas-card-kind">{t(`drama.card.${node.kind}`)}</span>
                  <span className="canvas-card-quick">
                    {(node.path || node.text !== undefined) && (
                      <TooltipButton
                        tooltip={t(node.text !== undefined ? "drama.editCard" : "drama.inspectCard")}
                        ariaLabel={t(node.text !== undefined ? "drama.editCard" : "drama.inspectCard")}
                        onClick={() => openEditorForCard(node)}
                      >
                        {node.text !== undefined ? <Pencil size={13} /> : <Expand size={13} />}
                      </TooltipButton>
                    )}
                    {!busy && !state.error && (
                      <TooltipButton
                        tooltip={t("drama.removeCard")}
                        ariaLabel={t("drama.removeCard")}
                        onClick={() => removeSelected([node.id])}
                      >
                        <Trash2 size={13} />
                      </TooltipButton>
                    )}
                  </span>
                </span>
              </header>
              <Contents node={node} busy={busy || !!state.error} retryModel={retryModel} retry={() => {
                if (!binding || !node.job) studio.choices.show();
                else void board.send(binding, state.nodes[index]!);
              }} />
              <footer>
                <span className="canvas-card-summary" title={node.job?.prompt}>
                  {cardFooterSummary(node, t("drama.status.succeeded"))}
                </span>
                <span className="canvas-card-foot-right">
                  {node.status === "ready" && typeof node.cost === "number" && (
                    <span
                      className="canvas-card-cost"
                      title={t("drama.spentAmount", { cost: formatStarAiMediaPrice(node.cost) })}
                    >
                      {formatStarAiMediaPrice(node.cost)}
                    </span>
                  )}
                  {node.status === "ready" && (
                    <Button size="sm" variant="ghost" onClick={() => referenceInChat([node.id])}>
                      {t("drama.write")}
                    </Button>
                  )}
                </span>
              </footer>
            </article>;
          })}
        </div>
        {selectedNodes.length > 0 && !state.error && (
          <div className="canvas-selection-bar" role="toolbar" aria-label={t("drama.selectionActions")}>
            <span className="canvas-selection-count">{t("drama.selectedCount", { n: selectedNodes.length })}</span>
            <Button size="sm" variant="ghost" onClick={() => referenceInChat()}>
              <MessageSquarePlus size={13} aria-hidden />{t("drama.referenceInChat")}
            </Button>
            {primarySelected && (primarySelected.text !== undefined || primarySelected.path) && (
              <Button size="sm" variant="ghost" onClick={() => openEditorForCard(primarySelected)}>
                {primarySelected.text !== undefined ? <Pencil size={13} aria-hidden /> : <Expand size={13} aria-hidden />}
                {t(primarySelected.text !== undefined ? "drama.editCard" : "drama.inspectCard")}
              </Button>
            )}
            {selectedNodes.length >= 2 && !busy && (
              <>
                <TooltipButton tooltip={t("drama.layoutRow")} ariaLabel={t("drama.layoutRow")}
                  onClick={() => board.applyLocal([{ op: "layout", ids: state.selection, direction: "row" }], studio.choices.binding)}>
                  <Columns3 size={14} />
                </TooltipButton>
                <TooltipButton tooltip={t("drama.layoutColumn")} ariaLabel={t("drama.layoutColumn")}
                  onClick={() => board.applyLocal([{ op: "layout", ids: state.selection, direction: "column" }], studio.choices.binding)}>
                  <Rows3 size={14} />
                </TooltipButton>
                <TooltipButton tooltip={t("drama.layoutGrid")} ariaLabel={t("drama.layoutGrid")}
                  onClick={() => board.applyLocal([{ op: "layout", ids: state.selection, direction: "grid" }], studio.choices.binding)}>
                  <Grid2x2 size={14} />
                </TooltipButton>
                <TooltipButton tooltip={t("drama.connectSelected")} ariaLabel={t("drama.connectSelected")}
                  onClick={connectSelectedChain}>
                  <Link2 size={14} />
                </TooltipButton>
              </>
            )}
            {!busy && (
              <TooltipButton tooltip={t("drama.removeCard")} ariaLabel={t("drama.removeCard")} onClick={() => removeSelected()}>
                <Trash2 size={14} />
              </TooltipButton>
            )}
            <TooltipButton tooltip={t("common.close")} ariaLabel={t("common.close")} onClick={() => board.update({ selection: [] })}>
              <X size={14} />
            </TooltipButton>
          </div>
        )}
        <div className="image-zoom">
          <TooltipButton tooltip="−" ariaLabel="−" onClick={canvas.zoomOut}><Minus size={15} /></TooltipButton>
          <Button variant="ghost" size="sm" onClick={canvas.resetZoom}>{Math.round(zoom * 100)}%</Button>
          <TooltipButton tooltip="+" ariaLabel="+" onClick={canvas.zoomIn}><Plus size={15} /></TooltipButton>
          <TooltipButton tooltip={t("drama.fitImages")} ariaLabel={t("drama.fitImages")} onClick={canvas.fitAll}><Maximize size={14} /></TooltipButton>
        </div>
      </div>
      {editor && (
        <CardEditorDialog
          draft={editor}
          onClose={() => setEditor(undefined)}
          onSave={({ kind, title, text }) => {
            if (editor.mode === "create") {
              const id = freshCardId(state.nodes.map(n => n.id), kind === "shot" ? "s" : "t");
              const anchor = editor.anchor ?? viewportCenterAnchor();
              board.applyLocal([
                { op: "create", id, kind, title, text },
                { op: "move", id, x: Math.round(anchor.x), y: Math.round(anchor.y) },
              ], studio.choices.binding);
            } else if (editor.id) {
              board.applyLocal([{ op: "update", id: editor.id, title, text }], studio.choices.binding);
            }
            setEditor(undefined);
          }}
          onAskAgent={({ kind, title, text }) => {
            let targetId = editor.id;
            if (editor.mode === "create") {
              const id = freshCardId(state.nodes.map(n => n.id), kind === "shot" ? "s" : "t");
              const anchor = editor.anchor ?? viewportCenterAnchor();
              if (board.applyLocal([
                { op: "create", id, kind, title, text },
                { op: "move", id, x: Math.round(anchor.x), y: Math.round(anchor.y) },
              ], studio.choices.binding)) {
                targetId = id;
              }
            } else if (editor.id) {
              board.applyLocal([{ op: "update", id: editor.id, title, text }], studio.choices.binding);
            }
            setEditor(undefined);
            if (targetId) referenceInChat([targetId]);
          }}
        />
      )}
      {inspectedNode && (
        <MediaLightboxDialog
          node={inspectedNode}
          busy={busy || !!state.error}
          related={{
            upstream: state.edges.filter(e => e.to === inspectedNode.id)
              .map(e => state.nodes.find(n => n.id === e.from)).filter((n): n is Card => !!n),
            downstream: state.edges.filter(e => e.from === inspectedNode.id)
              .map(e => state.nodes.find(n => n.id === e.to)).filter((n): n is Card => !!n),
          }}
          onRename={title => board.applyLocal([{ op: "update", id: inspectedNode.id, title }], studio.choices.binding)}
          onReference={() => {
            setInspectId(undefined);
            referenceInChat([inspectedNode.id]);
          }}
          onOpenInPanel={() => {
            const path = inspectedNode.path;
            setInspectId(undefined);
            if (path) useAppStore.getState().openFileInWorkPanel(path);
          }}
          onRemove={() => {
            const id = inspectedNode.id;
            setInspectId(undefined);
            removeSelected([id]);
          }}
          onJumpTo={id => {
            const target = state.nodes.find(n => n.id === id);
            if (!target) return;
            board.update({ selection: [id] });
            if (target.path) setInspectId(id);
            else {
              setInspectId(undefined);
              openEditorForCard(target);
            }
          }}
          onClose={() => setInspectId(undefined)}
        />
      )}
    </section>
  </MediaSession.Provider>;
}
