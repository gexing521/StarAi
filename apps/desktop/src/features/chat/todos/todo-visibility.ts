import type { SessionTodo, SessionTodoSnapshot } from "@pi-desktop/shared";

/**
 * How long a newly completed checklist stays visible after its session becomes
 * idle. Long enough to register the final checkmark without leaving a finished
 * checklist permanently parked above the composer.
 */
export const TODO_FINISHED_VISIBLE_MS = 3_000;

/** True when a non-empty checklist has no pending or in-progress items left. */
export function isTodoListFinished(todos: readonly SessionTodo[]): boolean {
  return (
    todos.length > 0 &&
    todos.every((todo) => todo.status === "completed" || todo.status === "cancelled")
  );
}

export type TodoVisibilityEntry = {
  /** Whether the renderer watched this session work on an active checklist. */
  sawActive: boolean;
  /** Revision of the finished checklist currently in its completion grace window. */
  finishedRevision: number | null;
  /** Timestamp when the session became idle with `finishedRevision` completed. */
  finishedIdleAt: number | null;
  /** Revision already retired so reloads or later turns never revive it. */
  retiredRevision: number | null;
  /** Previous `sessionRunning` observed for this session. */
  wasRunning: boolean;
};

export type TodoVisibilityState = Readonly<Record<string, TodoVisibilityEntry>>;

export const EMPTY_TODO_VISIBILITY: TodoVisibilityState = {};

function sameEntry(a: TodoVisibilityEntry | undefined, b: TodoVisibilityEntry): boolean {
  return (
    a !== undefined &&
    a.sawActive === b.sawActive &&
    a.finishedRevision === b.finishedRevision &&
    a.finishedIdleAt === b.finishedIdleAt &&
    a.retiredRevision === b.retiredRevision &&
    a.wasRunning === b.wasRunning
  );
}

/**
 * Fold one session's todo snapshot and running state into visibility bookkeeping.
 *
 * Rules:
 * - Unfinished checklists (`pending` / `in_progress`) are always visible and mark
 *   the session as having active checklist work (`sawActive = true`).
 * - A checklist that is already finished on first observation while idle is
 *   immediately retired (history from an earlier turn or reload never lingers).
 * - A checklist watched finishing stays visible while the turn wraps up, then
 *   gets a brief post-idle grace window (`TODO_FINISHED_VISIBLE_MS`) before
 *   retiring.
 * - Starting a new turn (`wasRunning: false -> true`) while an earlier finished
 *   checklist is still in its grace window immediately retires the old revision.
 */
export function observeTodoVisibility(
  state: TodoVisibilityState,
  sessionId: string | null | undefined,
  snapshot: SessionTodoSnapshot | undefined,
  sessionRunning: boolean,
  now: number,
): TodoVisibilityState {
  if (!sessionId) return state;
  const current = state[sessionId];
  if (!snapshot || snapshot.todos.length === 0) {
    if (!current) return state;
    const next = { ...state };
    delete next[sessionId];
    return next;
  }

  const finished = isTodoListFinished(snapshot.todos);
  let nextEntry: TodoVisibilityEntry;

  if (!finished) {
    nextEntry = {
      sawActive: true,
      finishedRevision: null,
      finishedIdleAt: null,
      retiredRevision: null,
      wasRunning: sessionRunning,
    };
  } else if (current?.retiredRevision === snapshot.revision) {
    nextEntry = {
      ...current,
      sawActive: false,
      finishedRevision: null,
      finishedIdleAt: null,
      wasRunning: sessionRunning,
    };
  } else if (sessionRunning && current && !current.wasRunning && current.finishedIdleAt !== null) {
    // A brand-new turn started while the previous turn's completed checklist
    // was still inside its grace window: retire the old checklist immediately.
    nextEntry = {
      sawActive: false,
      finishedRevision: null,
      finishedIdleAt: null,
      retiredRevision: snapshot.revision,
      wasRunning: true,
    };
  } else if (current?.sawActive) {
    if (sessionRunning) {
      nextEntry = {
        sawActive: true,
        finishedRevision: snapshot.revision,
        finishedIdleAt: null,
        retiredRevision: null,
        wasRunning: true,
      };
    } else {
      const idleAt =
        current.finishedRevision === snapshot.revision && current.finishedIdleAt !== null
          ? current.finishedIdleAt
          : now;
      if (now - idleAt >= TODO_FINISHED_VISIBLE_MS) {
        nextEntry = {
          sawActive: false,
          finishedRevision: null,
          finishedIdleAt: null,
          retiredRevision: snapshot.revision,
          wasRunning: false,
        };
      } else {
        nextEntry = {
          sawActive: true,
          finishedRevision: snapshot.revision,
          finishedIdleAt: idleAt,
          retiredRevision: null,
          wasRunning: false,
        };
      }
    }
  } else {
    // Already finished without watching active work (session switch / reload):
    // retire immediately so a completed checklist does not clutter the composer.
    nextEntry = {
      sawActive: false,
      finishedRevision: null,
      finishedIdleAt: null,
      retiredRevision: snapshot.revision,
      wasRunning: sessionRunning,
    };
  }

  if (sameEntry(current, nextEntry)) return state;
  return { ...state, [sessionId]: nextEntry };
}

/**
 * Todos the dock should render right now:
 * - Unfinished lists always render.
 * - Finished lists render only while finishing their active turn or during the
 *   short post-idle grace window; already-retired or idle-loaded finished lists
 *   return an empty array so the dock hides cleanly.
 */
export function selectVisibleTodos(
  state: TodoVisibilityState,
  sessionId: string | null | undefined,
  snapshot: SessionTodoSnapshot | undefined,
  sessionRunning: boolean,
  now: number,
): readonly SessionTodo[] {
  if (!sessionId || !snapshot || snapshot.todos.length === 0) return [];
  if (!isTodoListFinished(snapshot.todos)) return snapshot.todos;

  const entry = state[sessionId];
  if (!entry || entry.retiredRevision === snapshot.revision) return [];
  if (!entry.sawActive) return [];
  if (sessionRunning) return snapshot.todos;
  // Keep the list visible across the single render frame after active work
  // finishes before the effect timestamps `finishedIdleAt`, preventing a
  // disappear-then-reappear flicker.
  if (entry.finishedIdleAt === null) return snapshot.todos;
  if (
    entry.finishedRevision === snapshot.revision &&
    now - entry.finishedIdleAt < TODO_FINISHED_VISIBLE_MS
  ) {
    return snapshot.todos;
  }
  return [];
}

/**
 * Timestamp when the finished checklist grace window closes, or `null` when no
 * expiry timer is needed.
 */
export function nextTodoExpiryAt(
  state: TodoVisibilityState,
  sessionId: string | null | undefined,
  snapshot: SessionTodoSnapshot | undefined,
  sessionRunning: boolean,
  now: number,
): number | null {
  if (!sessionId || !snapshot || sessionRunning || !isTodoListFinished(snapshot.todos)) {
    return null;
  }
  const entry = state[sessionId];
  if (
    !entry ||
    !entry.sawActive ||
    entry.retiredRevision === snapshot.revision ||
    entry.finishedRevision !== snapshot.revision ||
    entry.finishedIdleAt === null
  ) {
    return null;
  }
  const expiry = entry.finishedIdleAt + TODO_FINISHED_VISIBLE_MS;
  return expiry > now ? expiry : now;
}
