import { automaticEmployeeRole, employeeRoute } from "../../../../common/employee-routing";
import { useEffect, useMemo, useState } from "react";
import {
  GROUP_COLLABORATION_MODES,
  MAX_GROUP_MEMBERS,
  MIN_ACTIVE_GROUP_MEMBERS,
  defaultEmployeeAvatarGlyph,
  defaultEmployeeAvatarTone,
  groupMentionHandle,
  type EmployeeProfile,
  type GroupCollaborationMode,
  type SessionSummary,
} from "@pi-desktop/shared";
import {
  BookOpen,
  PanelRight,
  Plus,
  Search,
  Settings2,
  UserMinus,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  EmployeeAvatar,
  GroupAvatar,
  type AvatarMemberLike,
} from "../../../components/employees/EmployeeAvatar";
import { AnchoredMenu } from "../../../components/settings/AnchoredMenu";
import { cx } from "../../../components/ui";
import { useAppStore } from "../../../stores/app-store";
import { useEmployeesStore } from "../../../stores/employees-store";
import { GroupMemberActions, groupMemberStatus } from "./GroupMemberActions";
import { UpgradeToGroupDialog } from "./UpgradeToGroupDialog";

export function insertGroupMention(sessionId: string, displayName: string, memberId?: string): void {
  const config = useAppStore.getState().sessions.find((s) => s.id === sessionId)?.groupConfig;
  let handle = displayName;
  if (config && memberId) {
    const roster = useEmployeesStore.getState().employees.filter((e) => config.memberIds.includes(e.id));
    const member = roster.find((e) => e.id === memberId);
    handle = groupMentionHandle(member ?? { id: memberId, displayName: "" }, roster);
  }
  useAppStore.setState({
    composerPrefill: { sessionId, text: `@${handle} `, fileReferences: [], appendMention: true },
  });
}

function matchesMemberQuery(
  query: string,
  item: { id: string; displayName: string; role?: string; description?: string },
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = `${item.displayName} ${item.role ?? ""} ${item.id} ${item.description ?? ""}`.toLowerCase();
  return haystack.includes(q);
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
  const providers = useAppStore((s) => s.providers);
  const updateGroupConfig = useEmployeesStore((s) => s.updateGroupConfig);
  const runState = useEmployeesStore((s) => s.groupRunStates[session.id]);
  const setPage = useAppStore((s) => s.setPage);
  const showToast = useAppStore((s) => s.showToast);
  const [memberMenuOpen, setMemberMenuOpen] = useState(false);
  const [memberSearch, setMemberSearch] = useState("");
  const [mutatingId, setMutatingId] = useState<string | null>(null);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const upgradeBusy = useAppStore((s) => Boolean(s.runningSessions[session.id]));

  useEffect(() => {
    if (!loaded) void useEmployeesStore.getState().ensureLoaded();
  }, [loaded]);

  useEffect(() => {
    if (!memberMenuOpen) setMemberSearch("");
  }, [memberMenuOpen]);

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
    const automatic = !session.providerId && !session.modelId ? employeeRoute(automaticEmployeeRole(emp), providers) : undefined;
    const shortModel = session.modelId ?? (emp?.model?.includes("/")
      ? emp.model.split("/").slice(1).join("/")
      : emp?.model ?? automatic?.modelId);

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
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className="emp-btn emp-btn--secondary emp-btn--sm"
            data-testid="employee-upgrade-to-group"
            disabled={upgradeBusy}
            onClick={() => setUpgradeOpen(true)}
          >
            <UserPlus size={13} />
            <span>{t("groupChat.upgrade.buttonLabel")}</span>
          </button>
          <button
            type="button"
            className="emp-btn emp-btn--ghost emp-btn--sm"
            onClick={() => setPage("employees")}
          >
            <Settings2 size={13} />
            <span>{t("nav.employees")}</span>
          </button>
        </div>
        <UpgradeToGroupDialog
          session={session}
          open={upgradeOpen}
          onClose={() => setUpgradeOpen(false)}
        />
      </div>
    );
  }

  if (session.sessionKind !== "group" || !session.groupConfig) return null;

  const config = session.groupConfig;
  const mutedSet = new Set(config.mutedIds ?? []);
  const activeSpeakers = new Set(runState?.activeSpeakerIds ?? []);
  const leaderId = config.leaderId ?? config.memberIds[0];

  const members: Array<AvatarMemberLike & { role?: string; description?: string; muted: boolean }> =
    config.memberIds.map((id) => {
      const emp = byId.get(id);
      return {
        id,
        displayName: emp?.displayName ?? id,
        role: emp?.role,
        description: emp?.description,
        avatarTone: emp?.avatarTone ?? defaultEmployeeAvatarTone(id),
        avatarGlyph: emp?.avatarGlyph ?? defaultEmployeeAvatarGlyph(emp?.displayName ?? id, id),
        avatarImage: emp?.avatarImage,
        muted: mutedSet.has(id),
      };
    });

  const availableToAdd = employees.filter((e) => !config.memberIds.includes(e.id));
  const filteredAvailable = availableToAdd.filter((e) => matchesMemberQuery(memberSearch, e));
  const filteredMembers = members.filter((m) => matchesMemberQuery(memberSearch, m));
  const canRemoveMember = config.memberIds.length > MIN_ACTIVE_GROUP_MEMBERS;

  const handleModeChange = async (mode: GroupCollaborationMode) => {
    if (mode === config.mode) return;
    try {
      await updateGroupConfig(session.id, { ...config, mode });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    }
  };

  const handleAddMember = async (emp: EmployeeProfile) => {
    if (config.memberIds.includes(emp.id)) return;
    if (config.memberIds.length >= MAX_GROUP_MEMBERS) {
      showToast(t("groupChat.inspector.maxMembersHint", { max: MAX_GROUP_MEMBERS }), {
        variant: "info",
      });
      return;
    }
    setMutatingId(emp.id);
    try {
      await updateGroupConfig(session.id, {
        ...config,
        memberIds: [...config.memberIds, emp.id],
      });
      showToast(t("groupChat.inspector.memberAddedToast", { name: emp.displayName }), {
        variant: "info",
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setMutatingId(null);
    }
  };

  const handleRemoveMember = async (id: string, displayName: string) => {
    if (config.memberIds.length <= MIN_ACTIVE_GROUP_MEMBERS) {
      showToast(t("groupChat.inspector.minMembersHint"), { variant: "info" });
      return;
    }
    setMutatingId(id);
    try {
      const nextMembers = config.memberIds.filter((m) => m !== id);
      const nextLeader = config.leaderId === id ? nextMembers[0] : config.leaderId;
      const nextMuted = (config.mutedIds ?? []).filter((m) => m !== id);
      await updateGroupConfig(session.id, {
        ...config,
        memberIds: nextMembers,
        leaderId: nextLeader,
        mutedIds: nextMuted,
      });
      showToast(t("groupChat.inspector.memberRemovedToast", { name: displayName }), {
        variant: "info",
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setMutatingId(null);
    }
  };

  return (
    <header className="group-chat-header" data-testid="group-chat-header">
      <div className="group-chat-header-top">
        <div className="group-chat-title-block">
          <GroupAvatar title={session.title} image={config.avatarImage} />
          <div className="group-chat-title-meta">
            <h2 className="group-chat-title">{session.title}</h2>
            <span className="group-chat-count">
              {t("groupChat.header.memberCount", { count: members.length })}
            </span>
          </div>
          {runState?.running ? (
            <span className="group-status-pill">
              <span className="group-speaking-dot" />
              <span>{t("groupChat.header.runningStatus")}</span>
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
          const status = groupMemberStatus(m.id, m.muted, runState);
          return (
            <span
              key={m.id}
              className={cx(
                "group-member-pill",
                `emp-tone-${m.avatarTone}`,
                speaking && "is-speaking",
                m.muted && "is-muted",
              )}
            >
              <GroupMemberActions
                key={`${session.id}:${m.id}`}
                member={m}
                sessionId={session.id}
                busy={Boolean(runState?.running)}
                onMention={() => insertGroupMention(session.id, m.displayName, m.id)}
              />
              <button
                type="button"
                className="group-member-pill-main"
                title={
                  m.role
                    ? `${t("groupChat.header.clickToMention", { name: m.displayName })} · ${m.role}`
                    : t("groupChat.header.clickToMention", { name: m.displayName })
                }
                onClick={() => insertGroupMention(session.id, m.displayName, m.id)}
              >
                <span className="group-member-pill-name">@{m.displayName}</span>
                {status ? (
                  <span className="group-member-status" data-status={status}>
                    {t(`groupChat.participation.status.${status}`)}
                  </span>
                ) : m.role ? <span className="group-member-pill-role">{m.role}</span> : null}
                {speaking ? <span className="group-speaking-dot" /> : null}
              </button>
              {canRemoveMember ? (
                <button
                  type="button"
                  className="group-member-pill-remove"
                  title={t("groupChat.header.removeMemberTitle", { name: m.displayName })}
                  aria-label={t("groupChat.header.removeMemberTitle", { name: m.displayName })}
                  disabled={mutatingId === m.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleRemoveMember(m.id, m.displayName);
                  }}
                >
                  <X size={11} />
                </button>
              ) : null}
            </span>
          );
        })}

        <AnchoredMenu
          open={memberMenuOpen}
          onClose={() => setMemberMenuOpen(false)}
          menuClassName="group-member-popover"
          label={t("groupChat.header.manageMembers")}
          role="dialog"
          side="bottom"
          align="start"
          initialFocus="input"
          trigger={(ref) => (
            <button
              ref={ref}
              type="button"
              className={cx("group-add-member-btn", memberMenuOpen && "is-open")}
              onClick={() => setMemberMenuOpen((v) => !v)}
              aria-expanded={memberMenuOpen}
              data-testid="group-add-member-btn"
            >
              <UserPlus size={12} />
              <span>{t("groupChat.header.addMember")}</span>
            </button>
          )}
        >
          <div className="group-member-picker">
            <div className="group-member-picker-search">
              <Search size={13} />
              <input
                type="text"
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
                placeholder={t("groupChat.inspector.searchMemberPlaceholder")}
                aria-label={t("groupChat.inspector.searchMemberPlaceholder")}
              />
            </div>

            <div className="group-member-picker-list">
              <div className="group-member-picker-heading">
                {t("groupChat.inspector.availableToAdd")} ({availableToAdd.length})
              </div>
              {availableToAdd.length === 0 ? (
                <div className="group-member-picker-empty">
                  {t("groupChat.inspector.allAddedHint")}
                </div>
              ) : filteredAvailable.length === 0 ? (
                <div className="group-member-picker-empty">
                  {t("groupChat.inspector.noMatchingEmployees")}
                </div>
              ) : (
                filteredAvailable.map((emp) => (
                  <div key={emp.id} className="group-member-picker-row">
                    <div className="group-member-picker-ident">
                      <EmployeeAvatar
                        tone={emp.avatarTone}
                        glyph={emp.avatarGlyph}
                        image={emp.avatarImage}
                        size="xs"
                      />
                      <div className="group-member-picker-text">
                        <div className="group-member-picker-name-line">
                          <span className="group-member-picker-name">{emp.displayName}</span>
                          {emp.role ? (
                            <span className={cx("emp-role-pill composer-ac-role", `emp-tone-${emp.avatarTone}`)}>
                              {emp.role}
                            </span>
                          ) : null}
                        </div>
                        {emp.description ? (
                          <span className="group-member-picker-desc">{emp.description}</span>
                        ) : null}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="emp-btn emp-btn--primary emp-btn--sm"
                      disabled={mutatingId === emp.id || config.memberIds.length >= MAX_GROUP_MEMBERS}
                      onClick={() => void handleAddMember(emp)}
                      data-testid={`group-add-member-${emp.id}`}
                    >
                      <Plus size={12} />
                      <span>{t("groupChat.inspector.addAction")}</span>
                    </button>
                  </div>
                ))
              )}

              <div className="group-member-picker-heading">
                {t("groupChat.inspector.members")} ({members.length})
              </div>
              {filteredMembers.length === 0 ? (
                <div className="group-member-picker-empty">
                  {t("groupChat.inspector.noMatchingEmployees")}
                </div>
              ) : (
                filteredMembers.map((m) => (
                  <div key={m.id} className="group-member-picker-row">
                    <div className="group-member-picker-ident">
                      <EmployeeAvatar
                        tone={m.avatarTone!}
                        glyph={m.avatarGlyph!}
                        image={m.avatarImage}
                        size="xs"
                      />
                      <div className="group-member-picker-text">
                        <div className="group-member-picker-name-line">
                          <span className="group-member-picker-name">{m.displayName}</span>
                          {m.role ? (
                            <span className={cx("emp-role-pill composer-ac-role", `emp-tone-${m.avatarTone}`)}>
                              {m.role}
                            </span>
                          ) : null}
                          {leaderId === m.id ? (
                            <span className="composer-ac-tag">{t("groupChat.inspector.leader")}</span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="emp-btn emp-btn--ghost emp-btn--sm"
                      disabled={!canRemoveMember || mutatingId === m.id}
                      title={
                        canRemoveMember
                          ? t("groupChat.header.removeMemberTitle", { name: m.displayName })
                          : t("groupChat.inspector.minMembersHint")
                      }
                      onClick={() => void handleRemoveMember(m.id, m.displayName)}
                      data-testid={`group-remove-member-${m.id}`}
                    >
                      <UserMinus size={12} />
                      <span>{t("groupChat.inspector.removeMember")}</span>
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="group-member-picker-footer">
              <button
                type="button"
                className="emp-btn emp-btn--ghost emp-btn--sm"
                onClick={() => {
                  setMemberMenuOpen(false);
                  setPage("employees");
                }}
              >
                <Plus size={12} />
                <span>{t("groupChat.inspector.createEmployeeLink")}</span>
              </button>
            </div>
          </div>
        </AnchoredMenu>
      </div>
    </header>
  );
}
