import { employeesApi } from "../../../lib/employees-api";
import { groupActionErrorText } from "../../../lib/group-action-error";
import { useAppStore } from "../../../stores/app-store";

/**
 * Continue a stopped or budget-limited group run for its own request. The
 * session shows as running at once; a failure restores it and explains why.
 */
export async function continueGroupRun(sessionId: string): Promise<void> {
  const app = useAppStore.getState();
  if (app.runningSessions[sessionId]) return;
  useAppStore.setState((state) => ({
    error: null,
    errorCode: null,
    errorRetriable: null,
    runningSessions: { ...state.runningSessions, [sessionId]: true },
    ...(state.activeSessionId === sessionId ? { isRunning: true } : {}),
  }));
  try {
    await employeesApi.continueGroupRun(sessionId);
  } catch (error) {
    const message = groupActionErrorText(error, "continue");
    // A Stop or a newer message replaced it and already owns the running state.
    if (!message) return;
    useAppStore.setState((state) => ({
      runningSessions: { ...state.runningSessions, [sessionId]: false },
      ...(state.activeSessionId === sessionId ? { isRunning: false } : {}),
    }));
    useAppStore.getState().showToast(message, { variant: "error" });
  }
}
