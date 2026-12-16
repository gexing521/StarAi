import { useEffect, useMemo } from "react";
import {
  GROUP_COLLABORATION_MODES,
  defaultEmployeeAvatarGlyph,
  defaultEmployeeAvatarTone,
  type EmployeeProfile,
  type GroupCollaborationMode,
  type SessionSummary,
} from "@pi-desktop/shared";
import { BookOpen, Lock, PanelRight, Settings2, Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  EmployeeAvatar,
  EmployeeAvatarCluster,
  type AvatarMemberLike,
} from "../../../components/employees/EmployeeAvatar";
import { cx } from "../../../components/ui";
import { useAppStore } from "../../../stores/app-store";
import { useEmployeesStore } from "../../../stores/employees-store";

export function insertGroupMention(sessionId: string, displayName: string): void {
  const token = `@${displayName} `;
  const current = useAppStore.getState().composerPrefill;
  const baseText =
    current && current.sessionId === sessionId ? current.text : "";
  const nextText = baseText.includes(`@${displayName}`)
    ? baseText
    : baseText
      ? `${baseText.trimEnd()} ${token}`
      : token;
  useAppStore.setState({
    composerPrefill: {
      sessionId,
      text: nextText,
      fileReferences:
        current && current.sessionId === sessionId ? current.fileReferences : [],
    },
  });
}

export function GroupChatHeader({
  session,
  inspectorOpen,
  onToggleInspector,
}: {
  session: SessionSummary;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
}) {
  const { t } = useTranslation();
  const employees = useEmployeesStore((s) => s.employees);
  const loaded = useEmployeesStore((s) => s.loaded);
  const updateGroupConfig = useEmployeesStore((s) => s.updateGroupConfig);
  const runState = useEmployeesStore((s) => s.groupRunStates[session.id]);
  const setPage = useAppStore((s) => s.setPage);
  const showToast = useAppStore((s) => s.showToast);

  useEffect(() => {
    if (!loaded) void useEmployeesStore.getState().ensureLoaded();
  }, [loaded]);

  const byId = useMemo(() => {
    const map = new Map<string, EmployeeProfile>();
    for (const emp of employees) map.set(emp.id, emp);
    return map;
  }, [employees]);

  // 1-on-1 AI Employee header banner
  if (session.sessionKind === "employee" && session.employeeId) {
    const emp = byId.get(session.employeeId);
    const tone = emp?.avatarTone ?? defaultEmployeeAvatarTone(session.employeeId);
    const glyph =
      emp?.avatarGlyph ?? defaultEmployeeAvatarGlyph(session.title, session.employeeId);
    const shortModel = emp?.model?.includes("/")
      ? emp.model.split("/").slice(1).join("/")
      : emp?.model;

    return (
      <div className="employee-chat-header" data-testid="employee-chat-header">
        <div className="group-chat-title-block">
          <EmployeeAvatar tone={tone} glyph={glyph} image={emp?.avatarImage} size="sm" />
          <div className="group-chat-title-meta">
            <h2 className="group-chat-title">{emp?.displayName ?? session.title}</h2>
            {emp?.role ? (
              <span className={cx("emp-role-pill", `emp-tone-${tone}`)}>{emp.role}</span>
            ) : null}
            {shortModel ? <span className="emp-meta-chip">{shortModel}</span> : null}
            {emp?.knowledgeSources.length ? (
              <span className="emp-meta-chip">
                <BookOpen size={11} />
                <span>
                  {t("employees.card.knowledgeCount", {
                    count: emp.knowledgeSources.length,
                  })}
                </span>
              </span>
            ) : null}
          </div>
        </div>
        <button
          type="button"
          className="emp-btn emp-btn--ghost emp-btn--sm"
          onClick={() => setPage("employees")}
        >
          <Settings2 size={13} />
          <span>{t("nav.employees")}</span>
        </button>
      </div>
    );
  }

  if (session.sessionKind !== "group" || !session.groupConfig) return null;

  const config = session.groupConfig;
  const mutedSet = new Set(config.mutedIds ?? []);
  const activeSpeakers = new Set(runState?.activeSpeakerIds ?? []);
  const lockOwner = runState?.writeLockOwnerId
    ? byId.get(runState.writeLockOwnerId)?.displayName ?? runState.writeLockOwnerId
    : undefined;

  const members: Array<AvatarMemberLike & { role?: string; muted: boolean }> =
    config.memberIds.map((id) => {
      const emp = byId.get(id);
      return {
        id,
        displayName: emp?.displayName ?? id,
        role: emp?.role,
        avatarTone: emp?.avatarTone ?? defaultEmployeeAvatarTone(id),
        avatarGlyph: emp?.avatarGlyph ?? defaultEmployeeAvatarGlyph(emp?.displayName ?? id, id),
        avatarImage: emp?.avatarImage,
        muted: mutedSet.has(id),
      };
    });

  const handleModeChange = async (mode: GroupCollaborationMode) => {
    if (mode === config.mode) return;
    try {
      await updateGroupConfig(session.id, { ...config, mode });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    }
  };

  return (
    <header className="group-chat-header" data-testid="group-chat-header">
      <div className="group-chat-header-top">
        <div className="group-chat-title-block">
          <EmployeeAvatarCluster members={members} size="sm" max={4} />
          <div className="group-chat-title-meta">
            <h2 className="group-chat-title">{session.title}</h2>
            <span className="group-chat-count">
              {t("groupChat.header.memberCount", { count: members.length })}
            </span>
          </div>
          {runState?.running ? (
            <span className="group-status-pill">
              <span className="group-speaking-dot" />
              <span>
                {t("groupChat.header.roundProgress", {
                  round: runState.round,
                  max: runState.maxRounds,
                })}
              </span>
            </span>
          ) : null}
          {lockOwner ? (
            <span className="group-status-pill group-status-pill--lock">
              <Lock size={11} />
              <span>{t("groupChat.header.writeLockBadge", { name: lockOwner })}</span>
            </span>
          ) : null}
        </div>

        <div className="group-chat-controls">
          <div
            className="group-mode-segmented"
            role="radiogroup"
            aria-label={t("groupChat.modeLabel")}
          >
            {GROUP_COLLABORATION_MODES.map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={config.mode === m}
                className={cx("group-mode-btn", config.mode === m && "is-active")}
                title={t(`groupChat.modeHints.${m}`)}
                onClick={() => void handleModeChange(m)}
              >
                {t(`groupChat.modes.${m}`)}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={cx("emp-btn emp-btn--sm", inspectorOpen && "emp-btn--primary")}
            onClick={onToggleInspector}
            aria-expanded={inspectorOpen}
            data-testid="group-inspector-toggle"
          >
            {inspectorOpen ? <PanelRight size={13} /> : <Users size={13} />}
            <span>{t("groupChat.inspector.toggle")}</span>
          </button>
        </div>
      </div>

      <div className="group-member-strip" aria-label={t("groupChat.inspector.members")}>
        {members.map((m) => {
          const speaking = activeSpeakers.has(m.id);
          return (
            <button
              key={m.id}
              type="button"
              className={cx(
                "group-member-chip",
                `emp-tone-${m.avatarTone}`,
                speaking && "is-speaking",
                m.muted && "is-muted",
              )}
              title={t("groupChat.header.clickToMention", { name: m.displayName })}
              onClick={() => insertGroupMention(session.id, m.displayName)}
            >
              <EmployeeAvatar
                tone={m.avatarTone!}
                glyph={m.avatarGlyph!}
                image={m.avatarImage}
                size="xs"
              />
              <span>@{m.displayName}</span>
              {speaking ? <span className="group-speaking-dot" /> : null}
            </button>
          );
        })}
      </div>
    </header>
  );
}
