import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { canvasModel } from "@pi-desktop/shared";
import { LayoutDashboard, Maximize, Minus, Plus, RefreshCw } from "lucide-react";
import { Button, TooltipButton } from "../../components/ui";
import { useAppStore } from "../../stores/app-store";
import { useStudio } from "./studio-layout";
import { StudioSettings } from "./StudioSettings";
import { MediaPreview, MediaSession, ProjectImage } from "./Media";
import { useInfiniteCanvas } from "./oh-story/use-infinite-canvas";
import { initialReadableViewport } from "./oh-story/canvas-viewport";
import type { ImageBoard } from "./image-board";
import type { Card } from "./canvas-graph";
import "./image-canvas.css";

function Contents({ node, retry, busy }: { node: Card; retry: () => void; busy: boolean }) {
  const { t } = useTranslation();
  if (node.problem) return <div role="alert">
    {t(node.problem === "failed" ? "drama.failedImage" : `drama.problem.${node.problem}`)}
    {node.job && <Button size="sm" disabled={busy} onClick={retry}>{t("drama.retryImage")} · {node.job.model}</Button>}
  </div>;
  if (node.text) return <p className="canvas-writing" data-canvas-scroll>{node.text}</p>;
  if (node.path) {
    const version = { id: node.id, targetId: node.id, path: node.path };
    if (node.kind === "image") return <ProjectImage version={{ ...version, kind: "image" }} alt={node.title} draggable={false} />;
    return <MediaPreview version={{ ...version, kind: node.kind === "video" ? "video" : "audio" }} />;
  }
  return <div role="status">{node.status === "running" && <progress />}
    {t(node.status === "review" ? "drama.status.awaiting_confirmation" : node.status === "running" ? "drama.generating" : "drama.status.pending")}</div>;
}

export function ImageCanvas({ board }: { board: ImageBoard }) {
  const { t } = useTranslation();
  const studio = useStudio()!;
  const state = useStore(board.store);
  useEffect(() => { void board.restore(); return board.stop; }, [board]);
  const { reveal } = studio;
  useEffect(() => { if (state.review) reveal(); }, [state.review, reveal]);
  const nodes = state.nodes.map(node => ({ ...node, width: 400, height: 290, initial: { x: node.x, y: node.y } }));
  const busy = state.loading || !!state.pending;
  const select = (id: string, extend = false) => board.update(s => ({ selection: !extend ? [id]
    : s.selection.includes(id) ? s.selection.filter(item => item !== id) : [...s.selection, id] }));
  const edit = (id: string) => { select(id); reveal(true); };
  const open = (node: Card) => {
    if (node.path) useAppStore.getState().openFileInWorkPanel(node.path);
    else edit(node.id);
  };
  const canvas = useInfiniteCanvas({ nodes, positions: Object.fromEntries(nodes.map(n => [n.id, n.initial])),
    viewport: state.viewport, selectedId: state.selection.at(-1), clearSelectionOnEscape: true, onActivate: open,
    defaultViewport: (rects, size) => initialReadableViewport(rects.slice(-1), size), onCommit: board.commit,
  });
  const { x, y, zoom } = canvas.viewport;
  return <MediaSession.Provider value={board.sessionId}>
    <section className="drama-studio image-studio" aria-label={t("drama.imageBoard")}>
      <header className="drama-toolbar">
        <Button className="canvas-episodes" size="sm" variant="ghost" disabled={busy} onClick={() => board.update({ episodes: true })}>{t("drama.episodes")}</Button>
        <span />
        {state.review && <Button size="sm" onClick={() => reveal()}>{t("drama.confirm")}</Button>}
        <TooltipButton tooltip={t("drama.refresh")} ariaLabel={t("drama.refresh")} disabled={busy} onClick={() => void board.restore()}><RefreshCw size={14} /></TooltipButton>
        <StudioSettings />
      </header>
      {state.error && <p className="drama-feedback" role="alert">{t(`drama.boardError.${state.error}`)}</p>}
      <div className="image-plane" ref={canvas.viewportRef} tabIndex={0} aria-label={t("drama.imageBoard")} role="application"
        style={{ backgroundPosition: `${x}px ${y}px`, backgroundSize: `${Math.max(10, 24 * zoom)}px ${Math.max(10, 24 * zoom)}px` }}
        onPointerDown={canvas.startPan} onKeyDown={canvas.onViewportKeyDown}>
        {!nodes.length && !state.error && <div className="image-start">
          <LayoutDashboard size={32} strokeWidth={1.5} />
          <p>{state.loading ? t("common.loading") : t("drama.boardHint")}</p>
          <Button variant="primary" disabled={state.loading} onClick={() => reveal(true)}>{t("drama.write")}</Button>
        </div>}
        <div className="image-world" style={{ transform: `translate(${x}px,${y}px) scale(${zoom})` }}>
          <svg className="canvas-edges" aria-hidden="true" width="1" height="1">
            {state.edges.map(({ from, to }, i) => {
              const a = canvas.positions[from]!, b = canvas.positions[to]!;
              return <line key={`${from}:${to}:${i}`} x1={a.x + 200} y1={a.y + 145} x2={b.x + 200} y2={b.y + 145}
                data-active={state.selection.includes(from) || state.selection.includes(to) || undefined} />;
            })}
          </svg>
          {nodes.map((node, index) => {
            const point = canvas.positions[node.id] ?? node.initial;
            return <article key={node.id} data-selected={state.selection.includes(node.id) || undefined} data-status={node.status} data-kind={node.kind}
              tabIndex={0} aria-label={node.title} style={{ left: point.x, top: point.y, width: node.width, height: node.height }}
              onPointerDown={e => {
                if (e.shiftKey || e.metaKey || e.ctrlKey) { e.stopPropagation(); select(node.id, true); }
                else if (!busy && !state.error) canvas.startDrag(e, node.id);
              }} onDoubleClick={e => { if (!(e.target as Element).closest("button,video,audio")) open(node); }}
              onKeyDown={e => {
                if (e.target === e.currentTarget && e.key === " ") { e.preventDefault(); select(node.id, e.shiftKey); }
                else canvas.onNodeKeyDown(e, node);
              }}>
              <header><strong title={node.title}>{node.title}</strong><span>{t(`drama.card.${node.kind}`)}</span></header>
              <Contents node={node} busy={busy || !!state.error} retry={() => {
                const binding = studio.choices.binding;
                if (!binding || !node.job || node.job.model !== canvasModel(node.job.kind, binding)) studio.choices.show();
                else void board.send(binding, state.nodes[index]!);
              }} />
              <footer><span title={node.job?.prompt}>{node.job?.prompt ?? node.path?.split("/").pop()}</span>
                {node.status === "ready" && <Button size="sm" variant="ghost" onClick={() => edit(node.id)}>{t("drama.write")}</Button>}
              </footer>
            </article>;
          })}
        </div>
        <div className="image-zoom">
          <TooltipButton tooltip="−" ariaLabel="−" onClick={canvas.zoomOut}><Minus size={15} /></TooltipButton>
          <Button variant="ghost" size="sm" onClick={canvas.resetZoom}>{Math.round(zoom * 100)}%</Button>
          <TooltipButton tooltip="+" ariaLabel="+" onClick={canvas.zoomIn}><Plus size={15} /></TooltipButton>
          <TooltipButton tooltip={t("drama.fitImages")} ariaLabel={t("drama.fitImages")} onClick={canvas.fitAll}><Maximize size={14} /></TooltipButton>
        </div>
      </div>
    </section>
  </MediaSession.Provider>;
}
