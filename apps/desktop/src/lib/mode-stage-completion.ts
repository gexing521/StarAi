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

/** Whether the `CompleteStage` call carries a non-success gate status that must surface explicitly. */
export function completeStageHasStructuredReport(message: UiMessage): boolean {
  const args = asRecord(message.toolArgs);
  const report = asRecord(args?.report);
  const outcomeStatus = nonEmptyString(stageOutcomeRecord(message)?.status);
  return (
    report?.status === "blocked" ||
    outcomeStatus === "blocked" ||
    outcomeStatus === "awaiting_approval"
  );
}

/**
 * Build user-facing Markdown from a settled `CompleteStage` tool call so the
 * final output stays visible outside the collapsed turn-process disclosure.
 *
 * Normal completed stages render only the model's `summary` (the internal
 * criterion checklist remains inside the collapsed `CompleteStage` tool row).
 * Blocked stages also surface the blocker reason, remaining work, and any
 * unmet/unverified criteria so the user knows what requires intervention.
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
  const isBlocked = reportStatus === "blocked" || outcomeStatus === "blocked";
  const blockerReason = nonEmptyString(report?.blockerReason);
  const outcomeMessage = nonEmptyString(outcome?.message);
  const remainingWork = Array.isArray(report?.remainingWork)
    ? report.remainingWork.map(nonEmptyString).filter(Boolean)
    : [];
  const unresolvedCriteria: string[] = [];
  if (isBlocked && Array.isArray(report?.outcomes)) {
    for (const raw of report.outcomes) {
      const item = asRecord(raw);
      if (!item || item.outcome === "met") continue;
      const criterion = nonEmptyString(item.criterion);
      const evidence = nonEmptyString(item.evidence);
      if (!criterion && !evidence) continue;
      if (criterion && evidence) {
        unresolvedCriteria.push(`- [ ] **${criterion}** — ${evidence}`);
      } else {
        unresolvedCriteria.push(`- [ ] ${criterion || evidence}`);
      }
    }
  }

  const sections: string[] = [];
  if (summary) sections.push(summary);

  if (isBlocked) {
    const reason = blockerReason || outcomeMessage;
    if (reason && (!summary || !summary.includes(reason))) {
      sections.push(`> ${reason}`);
    }
    if (remainingWork.length > 0) {
      sections.push(remainingWork.map((item) => `- ${item}`).join("\n"));
    }
    if (unresolvedCriteria.length > 0) {
      sections.push(unresolvedCriteria.join("\n"));
    }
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
