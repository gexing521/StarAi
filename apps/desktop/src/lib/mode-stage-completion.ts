import type { UiMessage } from "@pi-desktop/shared";

const SETTLED_STAGE_STATUSES = new Set([
  "finished",
  "advanced",
  "awaiting_approval",
  "blocked",
  "goto",
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function stageOutcomeRecord(message: UiMessage): Record<string, unknown> | undefined {
  const details = asRecord(asRecord(message.toolResult)?.details);
  return asRecord(details?.outcome);
}

/**
 * Whether a tool row is a settled `CompleteStage` call that ended its turn.
 *
 * `CompleteStage` terminates the agent turn immediately on settled outcomes
 * (`finished`, `advanced`, `awaiting_approval`, `blocked`, `goto`) without
 * allowing a trailing assistant text message. Failed exit checks keep the
 * turn running (`isError: true` / `status: "failed"`), so they are not settled.
 */
export function isSettledCompleteStageTool(message: UiMessage): boolean {
  if (message.role !== "tool" || message.toolName !== "CompleteStage") return false;
  if (message.status === "streaming" || message.status === "aborted") return false;
  if (
    message.isError === true ||
    message.toolStatus === "running" ||
    message.toolStatus === "error" ||
    message.toolStatus === "denied"
  ) {
    return false;
  }
  const outcomeStatus = nonEmptyString(stageOutcomeRecord(message)?.status);
  if (outcomeStatus) return SETTLED_STAGE_STATUSES.has(outcomeStatus);
  return message.toolStatus === "success";
}

/** Whether the `CompleteStage` call carries a structured completion report or non-success gate status. */
export function completeStageHasStructuredReport(message: UiMessage): boolean {
  const args = asRecord(message.toolArgs);
  const report = asRecord(args?.report);
  if (report) {
    const outcomes = Array.isArray(report.outcomes) && report.outcomes.length > 0;
    const remaining = Array.isArray(report.remainingWork) && report.remainingWork.length > 0;
    if (outcomes || remaining || nonEmptyString(report.blockerReason)) return true;
  }
  const outcomeStatus = nonEmptyString(stageOutcomeRecord(message)?.status);
  return outcomeStatus === "blocked" || outcomeStatus === "awaiting_approval";
}

/**
 * Build user-facing Markdown from a settled `CompleteStage` tool call so the
 * final output stays visible outside the collapsed turn-process disclosure.
 */
export function formatCompleteStageResponse(message: UiMessage): string {
  const args = asRecord(message.toolArgs);
  const outcome = stageOutcomeRecord(message);
  const summary = nonEmptyString(args?.summary);
  const report = asRecord(args?.report);
  const reportStatus =
    report?.status === "completed" || report?.status === "blocked"
      ? report.status
      : undefined;
  const outcomeStatus = nonEmptyString(outcome?.status);
  const blockerReason = nonEmptyString(report?.blockerReason);
  const outcomeMessage = nonEmptyString(outcome?.message);
  const remainingWork = Array.isArray(report?.remainingWork)
    ? report.remainingWork.map(nonEmptyString).filter(Boolean)
    : [];
  const criterionLines: string[] = [];
  if (Array.isArray(report?.outcomes)) {
    for (const raw of report.outcomes) {
      const item = asRecord(raw);
      if (!item) continue;
      const criterion = nonEmptyString(item.criterion);
      const evidence = nonEmptyString(item.evidence);
      if (!criterion && !evidence) continue;
      const mark = item.outcome === "met" ? "x" : " ";
      if (criterion && evidence) {
        criterionLines.push(`- [${mark}] **${criterion}** — ${evidence}`);
      } else {
        criterionLines.push(`- [${mark}] ${criterion || evidence}`);
      }
    }
  }

  const sections: string[] = [];
  if (summary) sections.push(summary);

  if (reportStatus === "blocked" || outcomeStatus === "blocked") {
    const reason = blockerReason || outcomeMessage;
    if (reason && (!summary || !summary.includes(reason))) {
      sections.push(`> ${reason}`);
    }
    if (remainingWork.length > 0) {
      sections.push(remainingWork.map((item) => `- ${item}`).join("\n"));
    }
  }

  if (criterionLines.length > 0) {
    sections.push(criterionLines.join("\n"));
  }

  if (sections.length === 0) {
    if (outcomeMessage) {
      sections.push(outcomeMessage);
    } else {
      const artifacts = asRecord(args?.artifacts);
      if (artifacts) {
        for (const value of Object.values(artifacts)) {
          const text = nonEmptyString(value);
          if (text) {
            sections.push(text);
            break;
          }
        }
      }
    }
  }

  return sections.join("\n\n").trim();
}
