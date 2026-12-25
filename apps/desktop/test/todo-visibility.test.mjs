import assert from "node:assert/strict";
import test from "node:test";
import {
  EMPTY_TODO_VISIBILITY,
  TODO_FINISHED_VISIBLE_MS,
  isTodoListFinished,
  nextTodoExpiryAt,
  observeTodoVisibility,
  selectVisibleTodos,
} from "../src/features/chat/todos/todo-visibility.ts";

const snap = (revision, todos) => ({
  sessionId: "s-1",
  revision,
  updatedAt: revision * 100,
  todos,
});

const done = [{ content: "ship it", status: "completed", priority: "high" }];
const cancelled = [{ content: "dropped", status: "cancelled", priority: "low" }];
const working = [
  { content: "done step", status: "completed", priority: "medium" },
  { content: "active step", status: "in_progress", priority: "high" },
];

test("isTodoListFinished distinguishes open work from completed or cancelled checklists", () => {
  assert.equal(isTodoListFinished([]), false);
  assert.equal(isTodoListFinished(working), false);
  assert.equal(isTodoListFinished(done), true);
  assert.equal(isTodoListFinished(cancelled), true);
  assert.equal(isTodoListFinished([...done, ...cancelled]), true);
});

test("already-finished checklist on idle load or session switch stays hidden immediately", () => {
  const s = snap(3, done);
  assert.deepEqual(selectVisibleTodos(EMPTY_TODO_VISIBILITY, "s-1", s, false, 1_000), []);
  const observed = observeTodoVisibility(EMPTY_TODO_VISIBILITY, "s-1", s, false, 1_000);
  assert.deepEqual(selectVisibleTodos(observed, "s-1", s, false, 1_000), []);
  assert.equal(nextTodoExpiryAt(observed, "s-1", s, false, 1_000), null);
  // A subsequent turn starting must never revive the already-retired completed checklist.
  const nextTurn = observeTodoVisibility(observed, "s-1", s, true, 2_000);
  assert.deepEqual(selectVisibleTodos(nextTurn, "s-1", s, true, 2_000), []);
});

test("watched checklist stays visible while finishing, gets a brief post-idle grace window, then hides", () => {
  const activeSnap = snap(1, working);
  const doneSnap = snap(2, done);

  // Active work while running: visible.
  let vis = observeTodoVisibility(EMPTY_TODO_VISIBILITY, "s-1", activeSnap, true, 1_000);
  assert.equal(selectVisibleTodos(vis, "s-1", activeSnap, true, 1_000).length, 2);

  // All items complete while session is still wrapping up its final reply: stays visible, no expiry yet.
  vis = observeTodoVisibility(vis, "s-1", doneSnap, true, 2_000);
  assert.equal(selectVisibleTodos(vis, "s-1", doneSnap, true, 2_000).length, 1);
  assert.equal(nextTodoExpiryAt(vis, "s-1", doneSnap, true, 2_000), null);

  // On the exact render frame when sessionRunning flips true -> false before the
  // effect stamps finishedIdleAt, the completed checklist stays visible (no 1-frame flicker).
  assert.equal(selectVisibleTodos(vis, "s-1", doneSnap, false, 3_000).length, 1);

  // Session becomes idle: stays visible briefly during grace window.
  vis = observeTodoVisibility(vis, "s-1", doneSnap, false, 3_000);
  assert.equal(selectVisibleTodos(vis, "s-1", doneSnap, false, 3_000).length, 1);
  assert.equal(
    nextTodoExpiryAt(vis, "s-1", doneSnap, false, 3_000),
    3_000 + TODO_FINISHED_VISIBLE_MS,
  );

  // Once the grace window elapses, the finished checklist hides and stays retired.
  const afterGrace = 3_000 + TODO_FINISHED_VISIBLE_MS;
  assert.deepEqual(selectVisibleTodos(vis, "s-1", doneSnap, false, afterGrace), []);
  vis = observeTodoVisibility(vis, "s-1", doneSnap, false, afterGrace);
  assert.equal(nextTodoExpiryAt(vis, "s-1", doneSnap, false, afterGrace), null);

  // Starting a brand-new turn with no new TodoWrite keeps the old finished list hidden.
  vis = observeTodoVisibility(vis, "s-1", doneSnap, true, afterGrace + 500);
  assert.deepEqual(selectVisibleTodos(vis, "s-1", doneSnap, true, afterGrace + 500), []);

  // Writing a brand-new active checklist in a later turn shows it again.
  const freshSnap = snap(3, working);
  vis = observeTodoVisibility(vis, "s-1", freshSnap, true, afterGrace + 1_000);
  assert.equal(selectVisibleTodos(vis, "s-1", freshSnap, true, afterGrace + 1_000).length, 2);
});

test("starting a new turn during the completion grace window retires the finished checklist immediately", () => {
  let vis = observeTodoVisibility(EMPTY_TODO_VISIBILITY, "s-1", snap(1, working), true, 1_000);
  vis = observeTodoVisibility(vis, "s-1", snap(2, done), false, 2_000);
  assert.equal(selectVisibleTodos(vis, "s-1", snap(2, done), false, 2_500).length, 1);

  vis = observeTodoVisibility(vis, "s-1", snap(2, done), true, 2_600);
  assert.deepEqual(selectVisibleTodos(vis, "s-1", snap(2, done), true, 2_600), []);
});
