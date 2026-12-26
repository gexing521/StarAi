import { useMemo, useState } from "react";
import {
  defaultEmployeeAvatarGlyph,
  defaultEmployeeAvatarTone,
  type EmployeeProfile,
  type SessionSummary,
} from "@pi-desktop/shared";
import { Play, Square } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmployeeAvatar } from "../../../components/employees/EmployeeAvatar";
import { Button, cx } from "../../../components/ui";
import { employeesApi } from "../../../lib/employees-api";
import { useAppStore } from "../../../stores/app-store";
import { useEmployeesStore } from "../../../stores/employees-store";
import { insertGroupMention } from "./GroupChatHeader";
import { continueGroupRun } from "./group-continue";
import { GroupAskCard } from "./GroupAskCard";
import { GroupDeliveryFiles } from "./GroupDeliveryFiles";
import { GroupTaskBoard } from "./GroupTaskBoard";

const REVIEW_ISSUES = new Set(["plan", "delivery", "unavailable", "decision"]);

/** Only a pause reason this build can explain replaces the generic review notice. */
function reviewIssueKey(value: unknown): string | undefined {
  return typeof value === "string" && REVIEW_ISSUES.has(value) ? value : undefined;
}

export function GroupComposerBar({ session }: { session: SessionSummary }) {
  const { t, i18n } = useTranslation();
  const employees = useEmployeesStore((s) => s.employees);
  const runState = useEmployeesStore((s) => s.groupRunStates[session.id]);
  const sessionRunning = useAppStore((s) => Boolean(s.runningSessions[session.id]));
  const [dismissedAskKey, setDismissedAskKey] = useState<string | null>(null);

  const byId = useMemo(() => {
    const map = new Map<string, EmployeeProfile>();
    for (const emp of employees) map.set(emp.id, emp);
    return map;
  }, [employees]);

  if (session.sessionKind !== "group" || !session.groupConfig) return null;
  const config = session.groupConfig;
  const mutedSet = new Set(config.mutedIds ?? []);
  const everyone = t("groupChat.participation.everyone");
  const names = (ids?: string[]) => (ids ?? []).map((id) => byId.get(id)?.displayName ?? id).join(", ");
  const skipped = runState?.skippedSpeakerIds?.length
    ? t("groupChat.skipped", { names: names(runState.skippedSpeakerIds) }) : undefined;
  // The reason rides on the settled state; a missing or unknown one keeps the generic notice.
  const pausedReason = runState && runState.notice === "reviewPending" ? reviewIssueKey(runState.reviewIssue) : undefined;
  const notice = runState?.notice
    ? pausedReason
      ? t(`groupChat.participation.reviewIssues.${pausedReason}`)
      : t(`groupChat.participation.notices.${runState.notice}`, { names: names(runState.awaitingSpeakerIds) })
    : undefined;
  const retry = runState?.running && runState.retrying;
  const tokenLimit = runState?.notice === "tokenLimit" && runState.maxRunTokens;
  const compact = tokenLimit ? new Intl.NumberFormat(i18n.resolvedLanguage, { notation: "compact", maximumFractionDigits: 1 }) : null;
  const pendingAsk = !runState?.running ? runState?.pendingAsk : undefined;
  const askKey = pendingAsk ? `${session.id}:${runState?.runId ?? ""}:${pendingAsk.employeeId}:${pendingAsk.question}` : null;
  const showAskCard = Boolean(pendingAsk && askKey !== dismissedAskKey);
  // Only actionable information belongs beside the editor. Group info owns statistics.
  const detail = retry ? t("groupChat.participation.retrying", {
    name: byId.get(retry.employeeId)?.displayName ?? retry.employeeId,
    attempt: retry.attempt,
    max: retry.maxAttempts,
  }) : !runState?.running ? [
    skipped,
    (skipped && runState?.notice === "skippedTargets") || (showAskCard && runState?.notice === "awaitingUser") ? "" : notice,
    compact && tokenLimit ? t("groupChat.participation.tokenProgress", {
      used: compact.format(runState?.tokensUsed ?? 0), max: compact.format(tokenLimit),
    }) : "",
  ].filter(Boolean).join(" · ") : "";

  return (
    <div className="group-composer-bar" data-testid="group-composer-bar">
      {showAskCard && pendingAsk ? (
        <GroupAskCard
          key={askKey}
          sessionId={session.id}
          ask={pendingAsk}
          employee={byId.get(pendingAsk.employeeId)}
          disabled={sessionRunning}
          onDismiss={() => setDismissedAskKey(askKey)}
        />
      ) : null}
      {runState?.tasks?.length ? (
        <GroupTaskBoard tasks={runState.tasks} byId={byId} running={Boolean(runState.running)} />
      ) : null}
      {!sessionRunning && !runState?.running && config.mode === "handoff" && config.continuousHandoff === false && (
        <GroupDeliveryFiles key={session.id} sessionId={session.id} run={runState} temporary={!session.projectPath} />
      )}
      <div className="group-composer-mentions">
        <span className="emp-hint">{t("groupChat.composer.mentionHint")}:</span>
        <Button
          type="button" variant="ghost" size="sm" className="group-member-chip group-mention-all"
          onClick={() => insertGroupMention(session.id, everyone)}
        >
          @{everyone}
        </Button>
        {config.memberIds.map((id) => {
          const emp = byId.get(id);
          const name = emp?.displayName ?? id;
          const tone = emp?.avatarTone ?? defaultEmployeeAvatarTone(id);
          const glyph = emp?.avatarGlyph ?? defaultEmployeeAvatarGlyph(name, id);
          return (
            <button
              key={id}
              type="button"
              className={cx(
                "group-member-chip",
                `emp-tone-${tone}`,
                mutedSet.has(id) && "is-muted",
              )}
              title={emp?.role ? `${name} · ${emp.role}` : name}
              onClick={() => insertGroupMention(session.id, name, id)}
            >
              <EmployeeAvatar tone={tone} glyph={glyph} image={emp?.avatarImage} size="xs" />
              <span>@{name}</span>
              {emp?.role ? <span className="group-member-pill-role">{emp.role}</span> : null}
            </button>
          );
        })}
      </div>

      {runState?.running || runState?.resumable || detail ? <div className="group-composer-routing">
        {detail ? <span role="status" title={detail}>{detail}</span> : null}
        {runState?.running ? (
          <button
            type="button"
            className="emp-btn emp-btn--danger emp-btn--sm"
            onClick={() => void employeesApi.stopGroupRun(session.id)}
          >
            <Square size={11} />
            <span>{t("groupChat.composer.stop")}</span>
          </button>
        ) : null}
        {!runState?.running && runState?.resumable ? (
          <button
            type="button"
            className="emp-btn emp-btn--primary emp-btn--sm"
            data-testid="group-continue"
            title={t("groupChat.composer.continueHint")}
            disabled={sessionRunning}
            onClick={() => void continueGroupRun(session.id)}
          >
            <Play size={11} />
            <span>{t("groupChat.composer.continue")}</span>
          </button>
        ) : null}
      </div> : null}
    </div>
  );
}
