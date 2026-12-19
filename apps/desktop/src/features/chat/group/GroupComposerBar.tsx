import { useMemo } from "react";
import {
  DEFAULT_GROUP_MAX_ROUNDS,
  DEFAULT_GROUP_MAX_TURNS,
  defaultEmployeeAvatarGlyph,
  defaultEmployeeAvatarTone,
  handoffRoundLimit,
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
import { GroupTaskBoard } from "./GroupTaskBoard";

export function GroupComposerBar({ session }: { session: SessionSummary }) {
  const { t, i18n } = useTranslation();
  const employees = useEmployeesStore((s) => s.employees);
  const runState = useEmployeesStore((s) => s.groupRunStates[session.id]);
  const sessionRunning = useAppStore((s) => Boolean(s.runningSessions[session.id]));

  const byId = useMemo(() => {
    const map = new Map<string, EmployeeProfile>();
    for (const emp of employees) map.set(emp.id, emp);
    return map;
  }, [employees]);

  if (session.sessionKind !== "group" || !session.groupConfig) return null;
  const config = session.groupConfig;
  const mutedSet = new Set(config.mutedIds ?? []);
  const everyone = t("groupChat.participation.everyone");
  const policy = config.mode === "discuss"
    ? t(`groupChat.participation.policies.${config.replyPolicy ?? "smart"}`)
    : t(`groupChat.modes.${config.mode}`);
  const names = (ids?: string[]) => (ids ?? []).map((id) => byId.get(id)?.displayName ?? id).join(", ");
  const skipped = runState?.skippedSpeakerIds?.length
    ? t("groupChat.skipped", { names: names(runState.skippedSpeakerIds) }) : undefined;
  const notice = runState?.notice
    ? t(`groupChat.participation.notices.${runState.notice}`, { names: names(runState.awaitingSpeakerIds) }) : undefined;
  const showWithSkipped = runState?.notice === "turnLimit" || runState?.notice === "tokenLimit" || runState?.notice === "handoffStalled";
  const compact = new Intl.NumberFormat(i18n.resolvedLanguage, { notation: "compact", maximumFractionDigits: 1 });
  const tokenProgress = runState?.maxRunTokens ? t("groupChat.participation.tokenProgress", {
    used: compact.format(runState.tokensUsed ?? 0),
    max: compact.format(runState.maxRunTokens),
  }) : "";
  // A budget stop also says how much the run spent.
  const detail = [
    skipped,
    skipped && !showWithSkipped ? "" : notice,
    runState?.notice === "tokenLimit" ? tokenProgress : "",
  ].filter(Boolean).join(" · ") || undefined;
  const reason = runState?.routeKind ? t(`groupChat.routeKinds.${runState.routeKind}`) : t("groupChat.header.runningStatus");
  const used = runState?.turnsStarted ?? 0;
  const routingHint = config.mode === "handoff" && config.continuousHandoff
    ? t("groupChat.composer.continuousHint", { mode: policy })
    : t("groupChat.composer.routingAutoHint", {
        mode: policy,
        max: config.mode === "handoff"
          ? Math.min(config.maxTurns ?? DEFAULT_GROUP_MAX_TURNS, handoffRoundLimit(config.memberIds.filter(id => !mutedSet.has(id) && byId.get(id)?.enabled !== false).length))
          : config.maxRounds ?? DEFAULT_GROUP_MAX_ROUNDS,
        turns: config.maxTurns ?? DEFAULT_GROUP_MAX_TURNS,
      });

  return (
    <div className="group-composer-bar" data-testid="group-composer-bar">
      {runState?.tasks?.length ? (
        <GroupTaskBoard tasks={runState.tasks} byId={byId} running={Boolean(runState.running)} />
      ) : null}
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

      <div className="group-composer-routing">
        <span role="status" title={detail}>
          {runState?.running
            ? [
                runState.continuousHandoff
                  ? t("groupChat.participation.continuousProgress", { used, reason })
                  : t("groupChat.participation.progress", { used, reason, max: runState.maxTurns ?? DEFAULT_GROUP_MAX_TURNS }),
                runState.retrying ? t("groupChat.participation.retrying", {
                  name: byId.get(runState.retrying.employeeId)?.displayName ?? runState.retrying.employeeId,
                  attempt: runState.retrying.attempt,
                  max: runState.retrying.maxAttempts,
                }) : "",
                tokenProgress,
              ].filter(Boolean).join(" · ")
            : detail || routingHint}
        </span>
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
      </div>
    </div>
  );
}
