import assert from "node:assert/strict";
import { register } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));

const { IPC } = await import("@pi-desktop/shared");
const { executeScheduledTask } = await import("../electron/main/runtime/scheduled-runner.ts");
const { registerScheduledIpc } = await import("../electron/main/ipc/scheduled-ipc.ts");

test("scheduledExecute and manual group runs use per-turn admission, never the direct session map", async () => {
  const handlers = new Map();
  const invoked = [];
  const runs = new Map();
  const hostCalls = [];

  const host = {
    async call(method, params) {
      hostCalls.push([method, params]);
      if (method === "scheduled.run") {
        return {
          sessionId: "group-session-1",
          sessionKind: "group",
          prompt: "Daily sync",
          runId: "run-group-1",
        };
      }
      return { ok: true };
    },
  };

  registerScheduledIpc({
    registrar: {
      handle(channel, fn) {
        handlers.set(channel, fn);
      },
      handleWithEvent() {},
      assertMainWindowSender() {},
    },
    getHost: () => host,
    scheduledRunsBySession: runs,
    dispatchGroup: async (launch, owner, isCurrent) => {
      assert.equal(owner, host);
      assert.ok(isCurrent());
      invoked.push(launch);
    },
    invoke: assert.fail,
    isQuitting: () => false,
  });

  const execute = handlers.get(IPC.invoke.scheduledExecute);
  assert.ok(execute, "scheduledExecute handler registered");
  const launch = await execute("task-group-1", true);

  assert.equal(launch.sessionId, "group-session-1");
  assert.equal(launch.sessionKind, "group");
  const manual = await handlers.get(IPC.invoke.scheduledRun)("task-group-1");
  assert.equal(runs.size, 0);
  assert.deepEqual(invoked, [launch, manual]);
  assert.deepEqual(hostCalls, [
    ["scheduled.run", { id: "task-group-1", automatic: true }],
    ["scheduled.run", { id: "task-group-1", automatic: false }],
  ]);
});

test("executeScheduledTask passes sessionKind and records dispatch failure on throw", async () => {
  const hostCalls = [];
  const runs = new Map();
  const host = {
    async call(method, params) {
      hostCalls.push([method, params]);
      if (method === "scheduled.run") {
        return {
          sessionId: "group-session-2",
          sessionKind: "group",
          prompt: "Weekly audit",
          runId: "run-group-2",
        };
      }
      return { ok: true };
    },
  };

  await assert.rejects(
    () =>
      executeScheduledTask({
        host,
        isCurrent: () => true,
        id: "task-group-2",
        automatic: false,
        runs,
        prompt: assert.fail,
        dispatchGroup: async launch => {
          assert.equal(launch.sessionKind, "group");
          assert.equal(runs.size, 0);
          throw new Error("group busy");
        },
      }),
    /group busy/,
  );

  assert.equal(runs.has("group-session-2"), false);
  assert.deepEqual(hostCalls[1], [
    "scheduled.finishRun",
    {
      runId: "run-group-2",
      status: "error",
      errorCode: "SCHEDULE_DISPATCH_FAILED",
    },
  ]);
});

test("the group ledger distinguishes failed work from a partial reply, a question and a stop", async () => {
  const { ledgerStatusForRun } = await import("../electron/main/services/group-ledger.ts");
  const status = state => ledgerStatusForRun({ running: false, ...state }, false, false);
  assert.equal(status({ failedSpeakerIds: ["a", "b"], completedSpeakerIds: [] }), "failed");
  assert.equal(status({ failedSpeakerIds: ["a"], completedSpeakerIds: ["b"] }), "completed");
  assert.equal(status({ tasks: [{ status: "failed" }] }), "failed");
  assert.equal(status({ tasks: [{ status: "blocked", note: "missingOutput" }] }), "failed");
  assert.equal(status({ notice: "awaitingUser", tasks: [{ status: "blocked", note: "awaitingUser" }] }), "waiting");
  assert.equal(status({ notice: "stopped", failedSpeakerIds: ["a"] }), "stopped");
});
