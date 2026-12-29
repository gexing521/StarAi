import { canvasImageDirectory, canvasModel, type CanvasTurn, type StudioTurnModels } from "@pi-desktop/shared";
import i18n from "i18next";
import { createStore } from "zustand";
import { api } from "../../lib/api";
import type { WorkPanelTab } from "../../lib/work-panel-tabs";
import { useAppStore, type AppState } from "../../stores/app-store";
import type { CanvasViewport } from "./oh-story/canvas-viewport";
import type { InfiniteCanvasPatch } from "./oh-story/use-infinite-canvas";
import { planCanvas, restoreCanvas, savedCanvas, type Card, type Graph } from "./canvas-graph";
import { runCanvasJobs, type Review } from "./canvas-queue";

export interface Board extends Graph {
  draft: string;
  ratio: string;
  viewport?: CanvasViewport;
  episodes: boolean;
  loading: boolean;
  error?: "read" | "save";
  pending?: string;
  stopping?: boolean;
  review?: Review;
  history: CanvasTurn["history"];
}

// Refreshing the current transcript is not navigation away from its canvas.
export function activeStudio(state: AppState) {
  const { activeSessionId, selectingSessionId } = state;
  if (!activeSessionId || (selectingSessionId && selectingSessionId !== activeSessionId)) return;
  return state.page === "chat" && state.workPanelOpen && state.activeWorkPanelTabId === "drama"
    ? state.workPanelTabs.find(tab => tab.kind === "drama") : undefined;
}

function createBoard(tab: WorkPanelTab, sessionId: string, projectPath: string) {
  const owner = { sessionId, projectPath };
  const store = createStore<Board>(() => ({ ...restoreCanvas(undefined, []), draft: "", ratio: "16:9", loading: true, episodes: false, history: [] }));
  const update = store.setState;
  const current = store.getState;
  let revision: string | null = null;
  let load = 0;
  let writes = Promise.resolve();
  let planning: string | undefined;
  function active() {
    const state = useAppStore.getState();
    const session = state.sessions.find(item => item.id === sessionId);
    return state.activeSessionId === sessionId && session?.projectPath === projectPath && activeStudio(state) === tab && !current().episodes;
  }
  async function restore() {
    if (current().pending) return;
    const token = ++load;
    update({ loading: true });
    try {
      await writes;
      const saved = await api.canvasDocument(owner);
      const root = await api.fsList("", sessionId);
      const files = root.entries.some(row => row.kind === "dir" && row.name === canvasImageDirectory)
        ? (await api.fsList(canvasImageDirectory, sessionId)).entries : [];
      if (token !== load) return;
      const graph = restoreCanvas(saved.document, files.filter(f => f.kind === "file").map(f => `${canvasImageDirectory}/${f.name}`));
      revision = saved.revision;
      update({ ...graph, loading: false, error: undefined });
    } catch {
      if (token === load) update({ loading: false, error: "read" });
    }
  }
  function persist() {
    const document = savedCanvas(current());
    writes = writes.then(async () => {
      if (current().error) return;
      revision = (await api.canvasDocument({ ...owner, document, revision })).revision;
    }).catch(() => update({ error: "save" }));
    return writes;
  }
  function commit({ positions, viewport, selectedId }: InfiniteCanvasPatch) {
    if (viewport) update({ viewport });
    if (selectedId !== undefined) update({ selection: selectedId ? [selectedId] : [] });
    if (!positions || current().loading || current().error || current().pending) return;
    update(s => ({ nodes: s.nodes.map(n => {
      const point = positions[n.id];
      return point && Math.abs(point.x) <= 1e6 && Math.abs(point.y) <= 1e6 ? { ...n, ...point } : n;
    }) }));
    void persist();
  }
  function stop() {
    if (!current().pending || current().stopping) return;
    update({ stopping: true });
    current().review?.decide(false);
    if (planning) void api.canvasStop({ sessionId, requestId: planning }).catch(() => {});
  }
  async function send(models: StudioTurnModels, retry?: Card) {
    const board = current();
    const user = retry ? `${i18n.t("drama.retryImage")} · ${retry.title}` : board.draft.trim();
    if (!user || !active() || board.loading || board.pending || board.error) return;
    if (retry && (!board.nodes.includes(retry) || !retry.job || !retry.problem || retry.job.model !== canvasModel(retry.job.kind, models))) return;
    update({ pending: user, draft: retry ? board.draft : "", stopping: false });
    const live = () => active() && !current().stopping && !current().error;
    const patch = (id: string, change: Partial<Card>) => update(s => ({ nodes: s.nodes.map(n => n.id === id ? { ...n, ...change } : n) }));
    let reply = "";
    try {
      await writes;
      if (!live()) return;
      let edits = 0;
      if (retry) patch(retry.id, { status: "queued", problem: undefined });
      else {
        planning = `t${crypto.randomUUID()}`;
        const answer = await api.canvasAgent({ ...owner, requestId: planning, instruction: user, models, ratio: board.ratio,
          selection: board.selection, edges: board.edges, history: board.history.slice(-8).map(h => ({ user: h.user, reply: h.reply.slice(0, 8000) })),
          nodes: board.nodes.map(({ id, kind, title, text, x, y, status }) => ({ id, kind, title, x, y, ...(text ? { text } : {}),
            status: status === "ready" ? "ready" : "failed" })),
        });
        planning = undefined;
        if (!live()) return;
        if (!answer.actions.length) { reply = answer.reply; return; }
        const graph = planCanvas(board, answer.actions, models, board.ratio);
        update(graph);
        edits = answer.actions.filter(a => a.op !== "generate").length;
        await persist();
      }
      const jobs = current().nodes.filter(n => n.status === "queued");
      const done = await runCanvasJobs(jobs, { owner, live, patch, persist, find: id => current().nodes.find(n => n.id === id),
        review: (card, quote, referenceTitle) => new Promise(resolve => {
          update({ review: { card, quote, referenceTitle, decide(accepted) {
            if (current().review?.quote !== quote) return;
            update({ review: undefined });
            resolve(accepted && live());
          } } });
        }),
      });
      reply = [edits && i18n.t("drama.applied", { n: edits }), jobs.length && i18n.t("drama.rendered", { done, total: jobs.length })].filter(Boolean).join(" · ");
    } catch (error) {
      if (!live()) return;
      const code = (error as { code?: string })?.code;
      reply = i18n.t(code === "VOICE_REFERENCE" ? "drama.needVoice" : code === "CANVAS_INVALID_PLAN" ? "drama.invalidPlan" : "drama.agentError");
      if (!retry && !current().draft) update({ draft: user });
    } finally {
      planning = undefined;
      if (current().error) reply = i18n.t("drama.boardError.save");
      else if (current().stopping || !reply) reply = [reply, i18n.t("drama.status.canceled")].filter(Boolean).join(" · ");
      update(s => ({ pending: undefined, review: undefined, stopping: false, history: [...s.history.slice(-49), { user, reply }] }));
    }
  }
  return { ...owner, store, update, restore, commit, send, stop };
}

export type ImageBoard = ReturnType<typeof createBoard>;
const boards = new WeakMap<WorkPanelTab, ImageBoard>();
export function imageBoard(tab: WorkPanelTab, sessionId: string, path: string) {
  const existing = boards.get(tab);
  if (existing?.sessionId === sessionId && existing.projectPath === path) return existing;
  const board = createBoard(tab, sessionId, path);
  boards.set(tab, board);
  return board;
}
