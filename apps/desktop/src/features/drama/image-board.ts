import {
  canvasImageDirectory, canvasModel,
  type CanvasAction, type CanvasAttachment, type CanvasImportBytes, type CanvasTurn, type StudioTurnModels,
} from "@pi-desktop/shared";
import i18n from "i18next";
import { createStore } from "zustand";
import { api } from "../../lib/api";
import { normalizeProjectPath } from "../../lib/sidebar-session-groups";
import type { WorkPanelTab } from "../../lib/work-panel-tabs";
import { useAppStore, type AppState } from "../../stores/app-store";
import type { CanvasViewport } from "./oh-story/canvas-viewport";
import type { InfiniteCanvasPatch } from "./oh-story/use-infinite-canvas";
import {
  CANVAS_STEP_X, freshCardId, mergeImportedItems, planCanvas, restoreCanvas, savedCanvas, tidyCanvasLayout, vacantAt,
  type Card, type Graph,
} from "./canvas-graph";
import { canvasOutcome, canvasReason } from "./canvas-feedback";
import { runCanvasJobs } from "./canvas-queue";
import { refreshStarAiBalance } from "../../hooks/use-star-ai-balance";

export type BoardAttachment = CanvasAttachment & { id: string; truncated?: boolean };

export interface Board extends Graph {
  draft: string;
  ratio: string;
  viewport?: CanvasViewport;
  episodes: boolean;
  loading: boolean;
  importing?: boolean;
  canUndo: boolean;
  notice?: string;
  error?: "read" | "save";
  pending?: string;
  stopping?: boolean;
  attachments: BoardAttachment[];
  promptHistory: string[];
  history: CanvasTurn["history"];
}

// Refreshing the current transcript is not navigation away from its canvas.
export function activeStudio(state: AppState) {
  const { activeSessionId, selectingSessionId } = state;
  if (!activeSessionId || (selectingSessionId && selectingSessionId !== activeSessionId)) return;
  return state.page === "chat" && state.workPanelOpen && state.activeWorkPanelTabId === "drama"
    ? state.workPanelTabs.find(tab => tab.kind === "drama") : undefined;
}

const MAX_UNDO_STEPS = 25;
const MAX_ATTACHMENTS = 8;

function snapshotGraph(graph: Graph): Graph {
  return {
    nodes: graph.nodes.map(n => ({ ...n })),
    edges: graph.edges.map(e => ({ ...e })),
    selection: [...graph.selection],
    hidden: [...graph.hidden],
  };
}

function createBoard(sessionId: string, projectPath: string) {
  const owner = { sessionId, projectPath };
  const store = createStore<Board>(() => ({
    ...restoreCanvas(undefined, []),
    draft: "",
    ratio: "16:9",
    loading: true,
    importing: false,
    canUndo: false,
    episodes: false,
    attachments: [],
    promptHistory: [],
    history: [],
  }));
  const update = store.setState;
  const current = store.getState;
  let revision: string | null = null;
  let load = 0;
  let initialized = false;
  let writes = Promise.resolve();
  let planning: string | undefined;
  const undoStack: Graph[] = [];

  function pushUndo(before: Graph) {
    undoStack.push(snapshotGraph(before));
    if (undoStack.length > MAX_UNDO_STEPS) undoStack.shift();
    update({ canUndo: undoStack.length > 0 });
  }

  function active() {
    const state = useAppStore.getState();
    const session = state.sessions.find(item => item.id === sessionId);
    return state.activeSessionId === sessionId
      && normalizeProjectPath(session?.projectPath ?? "") === normalizeProjectPath(projectPath)
      && !!activeStudio(state)
      && !current().episodes;
  }

  async function restore() {
    if (current().pending) return;
    initialized = true;
    const token = ++load;
    update({ loading: true, notice: undefined });
    try {
      await writes;
      const saved = await api.canvasDocument(owner);
      const root = await api.fsList("", sessionId);
      const files = root.entries.some(row => row.kind === "dir" && row.name === canvasImageDirectory)
        ? (await api.fsList(canvasImageDirectory, sessionId)).entries : [];
      if (token !== load) return;
      const graph = restoreCanvas(saved.document, files.filter(f => f.kind === "file").map(f => `${canvasImageDirectory}/${f.name}`));
      revision = saved.revision;
      undoStack.length = 0;
      update({ ...graph, loading: false, error: undefined, canUndo: false });
    } catch {
      if (token === load) update({ loading: false, error: "read" });
    }
  }

  async function ensureLoaded() {
    if (!initialized) await restore();
  }

  function persist() {
    const document = savedCanvas(current());
    writes = writes.then(async () => {
      if (current().error) return;
      revision = (await api.canvasDocument({ ...owner, document, revision })).revision;
    }).catch(() => update({ error: "save" }));
    return writes;
  }

  function commit({ positions, viewport, selectedId, selection }: InfiniteCanvasPatch & { selection?: string[] }) {
    if (viewport) update({ viewport });
    if (selection !== undefined) update({ selection });
    else if (selectedId !== undefined) update({ selection: selectedId ? [selectedId] : [] });
    if (!positions || current().loading || current().error || current().pending) return;
    const before = current();
    const changed = before.nodes.some(n => {
      const point = positions[n.id];
      return point && (point.x !== n.x || point.y !== n.y);
    });
    if (!changed) return;
    pushUndo(before);
    update(s => ({
      nodes: s.nodes.map(n => {
        const point = positions[n.id];
        return point && Math.abs(point.x) <= 1e6 && Math.abs(point.y) <= 1e6 ? { ...n, ...point } : n;
      }),
    }));
    void persist();
  }

  function applyLocal(actions: CanvasAction[], models?: StudioTurnModels): boolean {
    const board = current();
    if (!actions.length || board.loading || board.error || board.pending || actions.some(a => a.op === "generate")) return false;
    try {
      const next = planCanvas(board, actions, models, board.ratio);
      pushUndo(board);
      update({ ...next, notice: undefined });
      void persist();
      return true;
    } catch (error) {
      update({ notice: canvasReason(error, "plan") });
      return false;
    }
  }

  function tidyLayout(): boolean {
    const board = current();
    if (board.nodes.length < 2 || board.loading || board.error || board.pending) return false;
    const arranged = tidyCanvasLayout(board);
    const moved = arranged.nodes.some((n, i) => n.x !== board.nodes[i]?.x || n.y !== board.nodes[i]?.y);
    if (!moved) return false;
    pushUndo(board);
    update({ nodes: arranged.nodes, notice: undefined });
    void persist();
    return true;
  }

  function undo(): boolean {
    const board = current();
    if (!undoStack.length || board.loading || board.error || board.pending) return false;
    const previous = undoStack.pop()!;
    update({ ...previous, canUndo: undoStack.length > 0, notice: undefined });
    void persist();
    return true;
  }

  async function importFiles(
    source: { token?: string; projectFiles?: string[]; files?: CanvasImportBytes[] },
    options: { target?: "canvas" | "chat"; anchor?: { x: number; y: number } } = {},
  ) {
    const board = current();
    if (board.loading || board.error || board.pending || board.importing) return;
    update({ importing: true, notice: undefined });
    try {
      await writes;
      const items = await api.canvasImport({ ...owner, ...source });
      if (!items.length) return;
      const state = current();
      const pinTextToCanvas = options.target === "canvas";
      const anchor = options.anchor ?? (() => {
        const lastSelected = state.nodes.find(n => n.id === state.selection.at(-1));
        return lastSelected ? { x: lastSelected.x + CANVAS_STEP_X, y: lastSelected.y } : vacantAt(state.nodes);
      })();
      const merged = mergeImportedItems(state, items, { anchor, pinTextToCanvas });
      const nextAttachments = [...state.attachments];
      for (const att of merged.attachments) {
        if (nextAttachments.some(existing => existing.name === att.name && existing.text === att.text)) continue;
        if (nextAttachments.length >= MAX_ATTACHMENTS) break;
        nextAttachments.push({ ...att, id: `att-${crypto.randomUUID().slice(0, 8)}` });
      }
      if (merged.createdIds.length) pushUndo(state);
      const nextSelection = options.target === "chat" && merged.createdIds.length
        ? [...new Set([...state.selection.filter(id => merged.graph.nodes.some(n => n.id === id)), ...merged.createdIds])]
        : merged.graph.selection;
      update({
        ...merged.graph,
        selection: nextSelection,
        attachments: nextAttachments,
      });
      if (merged.createdIds.length) await persist();
    } catch (error) {
      update({ notice: canvasReason(error, "plan") });
    } finally {
      update({ importing: false });
    }
  }

  function pinAttachmentToCanvas(attachmentId: string, anchor?: { x: number; y: number }): string | undefined {
    const board = current();
    const att = board.attachments.find(item => item.id === attachmentId);
    if (!att || board.loading || board.error || board.pending) return;
    const id = freshCardId(board.nodes.map(n => n.id), "t");
    const pos = vacantAt(board.nodes, anchor?.x ?? 0, anchor?.y ?? 0);
    if (!applyLocal([
      { op: "create", id, kind: "text", title: att.name, text: att.text },
      { op: "move", id, x: Math.round(pos.x), y: Math.round(pos.y) },
    ])) return;
    update(s => ({ attachments: s.attachments.filter(item => item.id !== attachmentId), selection: [id] }));
    return id;
  }

  function removeAttachment(attachmentId: string) {
    update(s => ({ attachments: s.attachments.filter(item => item.id !== attachmentId) }));
  }

  function stop() {
    if (!current().pending || current().stopping) return;
    update({ stopping: true });
    if (planning) void api.canvasStop({ sessionId, requestId: planning }).catch(() => {});
  }

  async function send(models: StudioTurnModels, retry?: Card) {
    const board = current();
    const retryTarget = retry ? board.nodes.find(n => n.id === retry.id) : undefined;
    const user = retryTarget ? `${i18n.t("drama.retryImage")} · ${retryTarget.title}` : board.draft.trim();
    if (!user || !active() || board.loading || board.pending || board.error) return;
    if (retry && (!retryTarget?.job || !retryTarget.problem)) return;
    const sentAttachments = retryTarget ? [] : board.attachments;
    const historyLabel = sentAttachments.length
      ? `${sentAttachments.map(a => `[${a.name}]`).join(" ")}\n${user}`
      : user;
    update({
      pending: historyLabel,
      draft: retryTarget ? board.draft : "",
      attachments: retryTarget ? board.attachments : [],
      notice: undefined,
      stopping: false,
      promptHistory: retryTarget
        ? board.promptHistory
        : [...board.promptHistory.filter(entry => entry !== user).slice(-29), user],
    });
    const live = () => active() && !current().stopping && !current().error;
    const patch = (id: string, change: Partial<Card>) => update(s => ({ nodes: s.nodes.map(n => n.id === id ? { ...n, ...change } : n) }));
    let reply = "";
    try {
      await writes;
      if (!live()) return;
      let edits = 0;
      let repaired = false;
      if (retryTarget?.job) {
        const updatedModel = canvasModel(retryTarget.job.kind, models);
        patch(retryTarget.id, {
          status: "queued",
          problem: undefined,
          reason: undefined,
          job: { ...retryTarget.job, model: updatedModel },
        });
      } else {
        planning = `t${crypto.randomUUID()}`;
        const answer = await api.canvasAgent({
          ...owner,
          requestId: planning,
          instruction: user,
          models,
          ratio: board.ratio,
          selection: board.selection,
          edges: board.edges,
          ...(sentAttachments.length
            ? { attachments: sentAttachments.map(({ name, text }) => ({ name, text })) }
            : {}),
          history: board.history.slice(-8).map(h => ({ user: h.user, reply: h.reply.slice(0, 8000) })),
          nodes: board.nodes.map(({ id, kind, title, text, x, y, status }) => ({
            id, kind, title, x, y, ...(text ? { text } : {}),
            status: status === "ready" ? "ready" : "failed",
          })),
        });
        planning = undefined;
        if (!live()) return;
        if (!answer.actions.length) { reply = answer.reply; return; }
        const graph = planCanvas(board, answer.actions, models, board.ratio);
        repaired = !!answer.repaired;
        pushUndo(board);
        update(graph);
        edits = answer.actions.filter(a => a.op !== "generate").length;
        await persist();
      }
      const jobs = current().nodes.filter(n => n.status === "queued");
      const completed = await runCanvasJobs(jobs, {
        owner, live, patch, persist, find: id => current().nodes.find(n => n.id === id),
      });
      if (completed > 0) void refreshStarAiBalance().catch(() => {});
      const ids = new Set(jobs.map(job => job.id));
      reply = canvasOutcome(current().nodes.filter(card => ids.has(card.id)), edits, repaired);
    } catch (error) {
      if (!live()) return;
      const code = (error as { code?: string })?.code ?? "";
      const model = code.startsWith("CANVAS_VIDEO_") ? models.video : code === "VOICE_REFERENCE" ? models.voice
        : code === "CANVAS_IMAGE_COUNT" ? models.image : models.modelId;
      const reason = canvasReason(error, "plan");
      reply = `${model} · ${reason}`;
      if (code !== "CANVAS_INVALID_PLAN" && code !== "CANVAS_ID_CONFLICT") reply += `\n${i18n.t("drama.feedback.notSent")}`;
      if (!retryTarget) {
        update(s => ({
          draft: s.draft || user,
          attachments: s.attachments.length ? s.attachments : sentAttachments,
        }));
      }
    } finally {
      planning = undefined;
      if (current().error) reply = [reply, i18n.t("drama.boardError.save")].filter(Boolean).join("\n");
      else if (current().stopping || !active()) reply = [reply, i18n.t("drama.status.canceled")].filter(Boolean).join(" · ");
      else if (!reply) reply = i18n.t("drama.agentError");
      update(s => ({
        pending: undefined,
        stopping: false,
        history: [...s.history.slice(-49), { user: historyLabel, reply }],
      }));
    }
  }

  return {
    ...owner, store, update, restore, ensureLoaded, commit, applyLocal, tidyLayout, undo,
    importFiles, pinAttachmentToCanvas, removeAttachment, send, stop,
  };
}

export type ImageBoard = ReturnType<typeof createBoard>;
const boards = new Map<string, ImageBoard>();

function boardKey(sessionId: string, path: string) {
  return `${sessionId}\0${normalizeProjectPath(path) || path}`;
}

export function disposeImageBoard(sessionId: string) {
  for (const [key, board] of boards) {
    if (board.sessionId === sessionId) {
      board.stop();
      boards.delete(key);
    }
  }
}

export function imageBoard(_tab: WorkPanelTab, sessionId: string, path: string) {
  const key = boardKey(sessionId, path);
  const existing = boards.get(key);
  if (existing) return existing;
  while (boards.size >= 12) {
    const oldest = boards.keys().next().value as string | undefined;
    if (!oldest) break;
    boards.get(oldest)?.stop();
    boards.delete(oldest);
  }
  const board = createBoard(sessionId, path);
  boards.set(key, board);
  return board;
}
