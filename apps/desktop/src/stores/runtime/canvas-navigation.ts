import type { SessionSummary } from "@pi-desktop/shared";
import { clearSessionPanes, retainSessionPane } from "../../lib/session-panes";
import type { AppState } from "../app-state";
import { switchWorkPanelSession } from "../slices/work-panel-slice";
import type { SessionRuntime } from "./session-runtime";

export type Board = NonNullable<AppState["canvasTarget"]>;

export function belongsToBoard(row: SessionSummary, board?: Board) {
  return !!board && row.canvasId === board.canvasId && (row.projectPath ?? null) === board.projectPath &&
    (!row.source || row.source === "desktop") && !row.remoteWorkspace && !row.scheduledRun && !row.worktree &&
    (!row.sessionKind || row.sessionKind === "direct") && row.mode === "agent" && row.capabilities?.canUseLocalTools !== false;
}

/** A library has no active chat. Keep the return slot separate from board history. */
export function canvasNavigation(state: AppState, page: AppState["page"], runtime: SessionRuntime): Partial<AppState> {
  if (page === state.page || (page !== "canvas" && state.page !== "canvas")) return {};
  const entering = page === "canvas";
  const saved = state.canvasReturn;
  const id = !entering && state.sessions.some(row => row.id === saved?.sessionId && !row.canvasId) ? saved?.sessionId : undefined;
  const messages = id ? runtime.sessionTranscriptCache.get(id) ?? state.retainedTranscripts[id] ?? [] : [];
  return {
    ...switchWorkPanelSession(state, id),
    ...(id ? retainSessionPane(clearSessionPanes(), id, messages) : clearSessionPanes()),
    canvasReturn: entering ? { sessionId: state.activeSessionId, draftConfiguration: state.draftConfiguration } : undefined,
    canvasTarget: undefined, canvasConnectedId: undefined,
    draftConfiguration: entering ? null : saved?.draftConfiguration ?? null,
    activeSessionId: id, selectingSessionId: undefined, messages, isRunning: !!id && !!state.runningSessions[id],
  };
}
