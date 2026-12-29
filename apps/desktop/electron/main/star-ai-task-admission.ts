import { IPC } from "@pi-desktop/shared";

// Gate admission, not provider calls: tool continuations, approvals, result
// polling and cancellation must still work for already accepted tasks.
const taskStarts = new Set<string>([
  IPC.invoke.canvasAgent, IPC.invoke.canvasImage, IPC.invoke.canvasRender,
  IPC.invoke.agentPrompt, IPC.invoke.agentQueuePush, IPC.invoke.agentSteer,
  IPC.invoke.agentCompact, IPC.invoke.groupSend, IPC.invoke.groupRegenerate, IPC.invoke.groupContinue,
  IPC.invoke.employeesGenerateAvatar, IPC.invoke.groupPlanGoal,
  IPC.invoke.scheduledExecute, IPC.invoke.scheduledRun, IPC.invoke.liveVoicePrepare,
  IPC.invoke.liveVoiceConnect,
]);

let notice = "";

export function setUpgradeNotice(message: string) {
  notice = message;
}

export function assertTaskAdmission(channel: string) {
  if (notice && taskStarts.has(channel)) {
    throw Object.assign(new Error(notice), { errorCode: "PERMISSION_DENIED" });
  }
}
