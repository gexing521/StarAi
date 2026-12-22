import type { GroupOrchestrator } from "../services/group-orchestrator";
import type { DispatchGroup } from "./scheduled-runner";

/** Order admission per group, not globally. Only the admitted turn owns its Host run. */
export function createGroupRoutineDispatcher(
  getOrchestrator: () => Pick<GroupOrchestrator, "send">,
  report: (error: unknown, sessionId: string, runId: string) => void,
): DispatchGroup {
  const admissions = new Map<string, Promise<void>>();
  return async ({ sessionId, runId, prompt }, host, isCurrent) => {
    const previous = admissions.get(sessionId);
    const admission = (async () => {
      await previous?.catch(() => undefined);
      if (!isCurrent()) throw new Error("scheduled runtime stopped");
      await getOrchestrator().send({
        sessionId, text: prompt,
        routine: {
          isCurrent,
          onFinished(status) {
            void host.call("scheduled.finishRun", {
              runId, status, ...(status === "error" ? { errorCode: "GROUP_RUN_FAILED" } : {}),
            }).catch(error => report(error, sessionId, runId));
          },
        },
      });
    })();
    admissions.set(sessionId, admission);
    try {
      await admission;
    } finally {
      if (admissions.get(sessionId) === admission) admissions.delete(sessionId);
    }
  };
}
