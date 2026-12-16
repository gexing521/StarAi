import { useMemo } from "react";
import {
  defaultEmployeeAvatarGlyph,
  defaultEmployeeAvatarTone,
  type EmployeeProfile,
  type SessionSummary,
} from "@pi-desktop/shared";
import { Square } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmployeeAvatar } from "../../../components/employees/EmployeeAvatar";
import { cx } from "../../../components/ui";
import { employeesApi } from "../../../lib/employees-api";
import { useEmployeesStore } from "../../../stores/employees-store";
import { insertGroupMention } from "./GroupChatHeader";

export function GroupComposerBar({ session }: { session: SessionSummary }) {
  const { t } = useTranslation();
  const employees = useEmployeesStore((s) => s.employees);
  const runState = useEmployeesStore((s) => s.groupRunStates[session.id]);

  const byId = useMemo(() => {
    const map = new Map<string, EmployeeProfile>();
    for (const emp of employees) map.set(emp.id, emp);
    return map;
  }, [employees]);

  if (session.sessionKind !== "group" || !session.groupConfig) return null;
  const config = session.groupConfig;
  const mutedSet = new Set(config.mutedIds ?? []);

  return (
    <div className="group-composer-bar" data-testid="group-composer-bar">
      <div className="group-composer-mentions">
        <span className="emp-hint">{t("groupChat.composer.mentionHint")}:</span>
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
              onClick={() => insertGroupMention(session.id, name)}
            >
              <EmployeeAvatar tone={tone} glyph={glyph} image={emp?.avatarImage} size="xs" />
              <span>@{name}</span>
              {emp?.role ? <span className="group-member-pill-role">{emp.role}</span> : null}
            </button>
          );
        })}
      </div>

      <div className="group-composer-routing">
        <span>
          {runState?.running && runState.routingReason
            ? runState.routingReason
            : t("groupChat.composer.routingAutoHint", {
                mode: t(`groupChat.modes.${config.mode}`),
                max: config.maxRounds ?? 4,
              })}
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
      </div>
    </div>
  );
}
