import assert from "node:assert/strict";
import { register } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));

const { IPC } = await import("@pi-desktop/shared");
const { registerScheduledIpc } = await import("../electron/main/ipc/scheduled-ipc.ts");

for (const sessionKind of ["employee", "group", "direct"]) {
  test("scheduled IPC handles " + sessionKind + " launches from older hosts", async () => {
    const handlers = new Map(), runs = new Map(), invoked = [], finished = [];
    const host = { async call(method, params) {
      if (method === "scheduled.run") return { sessionId: "s", runId: "r", sessionKind, prompt: "Work" };
      assert.equal(method, "scheduled.finishRun");
      finished.push(params);
    } };
    registerScheduledIpc({
      registrar: { handle(channel, fn) { handlers.set(channel, fn); } },
      getHost: () => host, scheduledRunsBySession: runs, isQuitting: () => false,
      invoke: async (...args) => invoked.push(args),
    });
    const execute = handlers.get(IPC.invoke.scheduledExecute);
    if (sessionKind === "direct") {
      await execute("task", true);
      assert.equal(runs.get("s"), "r");
      assert.deepEqual(invoked, [[IPC.invoke.agentPrompt, [{ sessionId: "s", content: "Work" }]]]);
      assert.equal(finished.length, 0);
    } else {
      await assert.rejects(execute("task", true), /read-only/);
      await assert.rejects(handlers.get(IPC.invoke.scheduledRun)("task"), /read-only/);
      assert.equal(runs.size, 0);
      assert.equal(invoked.length, 0);
      assert.deepEqual(finished, Array(2).fill({ runId: "r", status: "error", errorCode: "SCHEDULE_DISPATCH_FAILED" }));
    }
  });
}
