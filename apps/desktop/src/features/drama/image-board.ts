import { canvasImageDirectory, isCanvasImage, type CanvasImageRequest } from "@pi-desktop/shared";
import { createStore } from "zustand";
import { api } from "../../lib/api";
import type { WorkPanelTab } from "../../lib/work-panel-tabs";
import { useAppStore } from "../../stores/app-store";
import type { CanvasViewport } from "./oh-story/canvas-viewport";
import type { CanvasPoint } from "./oh-story/production-runtime";

export interface ImageNode {
  id: string;
  path?: string;
  request?: CanvasImageRequest;
  status: "running" | "ready" | "failed";
}
export interface Board {
  nodes: ImageNode[];
  draft: string;
  ratio: string;
  positions: Record<string, CanvasPoint>;
  viewport?: CanvasViewport;
  selectedId?: string;
  episodes: boolean;
  loading: boolean;
  unreadable?: boolean;
}

function createBoard(sessionId: string, projectPath: string) {
  const store = createStore<Board>(() => ({ nodes: [], draft: "", ratio: "16:9", positions: {}, loading: true, episodes: false }));
  const update = store.setState;
  const current = store.getState;
  const busy = () => current().nodes.some(node => node.status === "running");
  let revision = 0;
  async function restore() {
    if (busy()) return;
    const token = ++revision;
    update({ loading: true, unreadable: false });
    try {
      const root = await api.fsList("", sessionId);
      if (token !== revision) return;
      const files = root.entries.some(row => row.kind === "dir" && row.name === canvasImageDirectory)
        ? (await api.fsList(canvasImageDirectory, sessionId)).entries : [];
      if (token !== revision) return;
      const previous = new Map(current().nodes.map(node => [node.path, node]));
      const nodes: ImageNode[] = files.filter(file => file.kind === "file").map(file => `${canvasImageDirectory}/${file.name}`)
        .filter(isCanvasImage).sort().slice(-200).map(path => previous.get(path) ?? { id: path, path, status: "ready" });
      nodes.push(...current().nodes.filter(node => node.status === "failed"));
      update({ nodes, loading: false, selectedId: nodes.find(node => node.id === current().selectedId)?.id });
    } catch {
      if (token === revision) update({ loading: false, unreadable: true });
    }
  }
  function generate(model: string, retry?: ImageNode) {
    const state = useAppStore.getState();
    const session = state.sessions.find(item => item.id === sessionId);
    const board = current();
    if (state.activeSessionId !== sessionId || session?.projectPath !== projectPath || state.selectingSessionId || state.page !== "chat"
      || !state.workPanelOpen || state.activeWorkPanelTabId !== "drama" || board.episodes || board.loading || busy()) return false;
    const reference = board.nodes.find(node => node.id === board.selectedId)?.path;
    const request = retry?.request ?? { sessionId, model, aspectRatio: board.ratio, reference, prompt: board.draft.trim() };
    if (!request.prompt || request.model !== model || (retry && retry.status !== "failed")) return false;
    const id = retry?.id ?? crypto.randomUUID();
    const node: ImageNode = { id, request, status: "running" };
    update({ selectedId: id, draft: retry ? board.draft : "", nodes: retry ? board.nodes.map(item => item.id === id ? node : item) : [...board.nodes, node] });
    const finish = (path?: string) => update(s => ({ nodes: s.nodes.map(item => item.id === id
      ? { ...item, path, status: path ? "ready" : "failed" } : item) }));
    void api.canvasImage(request).then(path => finish(isCanvasImage(path) ? path : undefined), () => finish());
    return true;
  }
  return { sessionId, projectPath, store, update, restore, generate };
}

export type ImageBoard = ReturnType<typeof createBoard>;
const boards = new WeakMap<WorkPanelTab, ImageBoard>();
export function imageBoard(tab: WorkPanelTab, sessionId: string, path: string) {
  const existing = boards.get(tab);
  if (existing?.sessionId === sessionId && existing.projectPath === path) return existing;
  const board = createBoard(sessionId, path);
  boards.set(tab, board);
  return board;
}
