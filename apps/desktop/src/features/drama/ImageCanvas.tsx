import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { ImagePlus, Maximize, Minus, Plus, RefreshCw, X } from "lucide-react";
import { Button, Select, Textarea, TooltipButton } from "../../components/ui";
import { useAppStore } from "../../stores/app-store";
import { useStudio } from "./studio-layout";
import { StudioSettings } from "./StudioSettings";
import { MediaSession, ProjectImage } from "./Media";
import { useInfiniteCanvas } from "./oh-story/use-infinite-canvas";
import { initialReadableViewport } from "./oh-story/canvas-viewport";
import type { ImageBoard, ImageNode } from "./image-board";
import "./image-canvas.css";

export function ImageCanvas({ board }: { board: ImageBoard }) {
  const { t } = useTranslation();
  const studio = useStudio()!;
  const state = useStore(board.store);
  useEffect(() => { void board.restore(); }, [board]);
  const nodes = state.nodes.map((node, index) => ({ ...node, width: 400, height: 290,
    initial: { x: index % 3 * 440, y: Math.floor(index / 3) * 330 } }));
  const busy = state.loading || nodes.some(item => item.status === "running");
  const open = (node: ImageNode) => {
    if (node.path) useAppStore.getState().openFileInWorkPanel(node.path);
  };
  const canvas = useInfiniteCanvas({ nodes, positions: state.positions, viewport: state.viewport, selectedId: state.selectedId,
    clearSelectionOnEscape: true, onActivate: open,
    defaultViewport: (rects, size) => initialReadableViewport(rects.slice(-1), size),
    onCommit: patch => board.update({ ...(patch.positions && { positions: patch.positions }), ...(patch.viewport && { viewport: patch.viewport }),
      ...(patch.selectedId !== undefined && { selectedId: patch.selectedId ?? undefined }) }),
  });
  const { x, y, zoom } = canvas.viewport;
  const model = studio.choices.models.image;
  return <MediaSession.Provider value={board.sessionId}>
    <section className="drama-studio image-studio" aria-label={t("drama.imageBoard")}>
      <header className="drama-toolbar">
        <Button className="canvas-episodes" size="sm" variant="ghost" disabled={busy} onClick={() => board.update({ episodes: true })}>{t("drama.episodes")}</Button>
        <span />
        <TooltipButton tooltip={t("drama.refresh")} ariaLabel={t("drama.refresh")} disabled={busy} onClick={() => void board.restore()}><RefreshCw size={14} /></TooltipButton>
        <StudioSettings />
      </header>
      {state.unreadable && <p className="drama-feedback" role="alert">{t("drama.loadFailed")}</p>}
      <div className="image-plane" ref={canvas.viewportRef} tabIndex={0} aria-label={t("drama.imageBoard")} role="application"
        style={{ backgroundPosition: `${x}px ${y}px`, backgroundSize: `${Math.max(10, 24 * zoom)}px ${Math.max(10, 24 * zoom)}px` }}
        onPointerDown={canvas.startPan} onKeyDown={canvas.onViewportKeyDown}>
        {!nodes.length && <div className="image-start">
          <ImagePlus size={32} strokeWidth={1.5} />
          <p>{state.loading ? t("common.loading") : t("drama.boardHint")}</p>
          <Button variant="primary" disabled={busy} onClick={() => studio.reveal(true)}>{t("drama.newImage")}</Button>
        </div>}
        <div className="image-world" style={{ transform: `translate(${x}px,${y}px) scale(${zoom})` }}>
          {nodes.map((node, i) => {
            const point = canvas.positions[node.id] ?? node.initial;
            const label = t("drama.imageNode", { n: i + 1 });
            return <article key={node.id} data-selected={state.selectedId === node.id || undefined} data-status={node.status}
              tabIndex={0} aria-label={label} style={{ left: point.x, top: point.y, width: node.width, height: node.height }}
              onPointerDown={e => canvas.startDrag(e, node.id)} onDoubleClick={() => open(node)}
              onKeyDown={e => canvas.onNodeKeyDown(e, node)}>
              <header><strong>{label}</strong><span>{node.request?.aspectRatio}</span></header>
              {node.path ? <ProjectImage version={{ id: node.id, targetId: node.id, path: node.path, kind: "image" }} alt={label} draggable={false} />
                : node.status === "running" ? <div role="status"><progress />{t("drama.generating")}</div>
                : <div role="alert">{t("drama.failedImage")}
                  <Button size="sm" disabled={busy} onClick={() => {
                    if (node.request?.model !== model) studio.choices.show();
                    else board.generate(model, node);
                  }}>{t("drama.retryImage")} · {node.request?.model}</Button></div>}
              <footer><span title={node.request?.prompt}>{node.request?.prompt ?? node.path?.split("/").pop()}</span>
                {node.path && <Button size="sm" variant="ghost" onClick={() => { board.update({ selectedId: node.id }); studio.reveal(true); }}>{t("drama.revise")}</Button>}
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

export function CanvasCommands({ board }: { board: ImageBoard }) {
  const { t } = useTranslation();
  const studio = useStudio()!;
  const state = useStore(board.store);
  const model = studio.choices.models.image;
  const active = state.nodes.findIndex(item => item.id === state.selectedId && item.path);
  const busy = state.loading || state.nodes.some(item => item.status === "running");
  const form = useRef<HTMLFormElement>(null);
  const history = useRef<HTMLDivElement>(null);
  useEffect(() => { if (studio.focusRequest && studio.open) form.current?.querySelector("textarea")?.focus(); }, [studio.focusRequest, studio.open]);
  useEffect(() => { if (history.current) history.current.scrollTop = history.current.scrollHeight; }, [state.nodes.length]);
  const action = t(active === -1 ? "drama.generate" : "drama.revise");
  return <section className="canvas-commands" aria-label={t("drama.creation")}>
    <div className="canvas-log" ref={history}>
      <p>{t("drama.railHint")}</p>
      {state.nodes.map((node, i) => node.request && <div key={node.id}>
        <p>{node.request.prompt}</p>
        <Button size="sm" variant="ghost" onClick={() => board.update({ selectedId: node.id })}>
          {t("drama.imageNode", { n: i + 1 })} · {t(node.status === "running" ? "drama.generating" : node.path ? "drama.status.succeeded" : "drama.status.failed")}
        </Button>
      </div>)}
    </div>
    <form ref={form} onSubmit={event => {
      event.preventDefault();
      if (board.generate(model) && studio.narrow) studio.toggle();
    }}>
      {active >= 0 && <Button size="sm" variant="ghost" onClick={() => board.update({ selectedId: undefined })} type="button">
        {t("drama.imageNode", { n: active + 1 })} · {t("drama.newImage")} <X size={13} />
      </Button>}
      <Textarea rows={4} maxLength={8000} aria-label={action} placeholder={t(active === -1 ? "drama.describe" : "drama.change")}
        value={state.draft} onChange={event => board.update({ draft: event.target.value })}
        onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!e.repeat) form.current?.requestSubmit(); } }} />
      <div><Button size="sm" type="button" variant="ghost" title={model} onClick={studio.choices.show}>{model}</Button>
        <Select value={state.ratio} aria-label={t("drama.ratio")} onChange={e => board.update({ ratio: e.target.value })}>
          {["16:9", "9:16", "1:1", "4:3", "3:4"].map(value => <option key={value}>{value}</option>)}
        </Select>
      </div>
      <footer><small>{t("drama.charge")}</small><Button type="submit" variant="primary" disabled={busy || !state.draft.trim()}>{action}</Button></footer>
    </form>
  </section>;
}
