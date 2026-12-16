import { useMemo, useState } from "react";
import {
  MIN_GROUP_MEMBERS,
  defaultEmployeeAvatarGlyph,
  defaultEmployeeAvatarTone,
  type EmployeeProfile,
  type SessionSummary,
} from "@pi-desktop/shared";
import {
  Crown,
  Download,
  FilePlus2,
  Lock,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmployeeAvatar } from "../../../components/employees/EmployeeAvatar";
import { cx } from "../../../components/ui";
import { employeesApi } from "../../../lib/employees-api";
import { useAppStore } from "../../../stores/app-store";
import { useEmployeesStore } from "../../../stores/employees-store";

const ROUND_PRESETS = [2, 4, 6] as const;

export function GroupInspectorDrawer({
  session,
  onClose,
}: {
  session: SessionSummary;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const employees = useEmployeesStore((s) => s.employees);
  const updateGroupConfig = useEmployeesStore((s) => s.updateGroupConfig);
  const runState = useEmployeesStore((s) => s.groupRunStates[session.id]);
  const showToast = useAppStore((s) => s.showToast);

  const config = session.groupConfig;
  const [topicDraft, setTopicDraft] = useState(config?.topic ?? "");
  const [exporting, setExporting] = useState(false);

  const byId = useMemo(() => {
    const map = new Map<string, EmployeeProfile>();
    for (const emp of employees) map.set(emp.id, emp);
    return map;
  }, [employees]);

  if (!config) return null;

  const mutedSet = new Set(config.mutedIds ?? []);
  const availableToAdd = employees.filter((e) => !config.memberIds.includes(e.id));
  const lockOwnerName = runState?.writeLockOwnerId
    ? byId.get(runState.writeLockOwnerId)?.displayName ?? runState.writeLockOwnerId
    : undefined;

  const commitConfig = async (patch: Partial<typeof config>) => {
    try {
      await updateGroupConfig(session.id, { ...config, ...patch });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    }
  };

  const toggleMute = (id: string) => {
    const next = mutedSet.has(id)
      ? (config.mutedIds ?? []).filter((m) => m !== id)
      : [...(config.mutedIds ?? []), id];
    void commitConfig({ mutedIds: next });
  };

  const removeMember = (id: string) => {
    if (config.memberIds.length <= MIN_GROUP_MEMBERS) {
      showToast(t("groupChat.inspector.minMembersHint"), { variant: "info" });
      return;
    }
    const nextMembers = config.memberIds.filter((m) => m !== id);
    const nextLeader = config.leaderId === id ? nextMembers[0] : config.leaderId;
    const nextMuted = (config.mutedIds ?? []).filter((m) => m !== id);
    void commitConfig({ memberIds: nextMembers, leaderId: nextLeader, mutedIds: nextMuted });
  };

  const addMember = (id: string) => {
    if (!id || config.memberIds.includes(id)) return;
    void commitConfig({ memberIds: [...config.memberIds, id] });
  };

  const handleAddSharedKnowledge = async () => {
    try {
      const picked = await employeesApi.pickKnowledgePaths("both");
      if (picked.canceled || !picked.sources.length) return;
      const existing = new Set(config.sharedKnowledgePaths ?? []);
      const nextPaths = [...(config.sharedKnowledgePaths ?? [])];
      for (const s of picked.sources) {
        if (!existing.has(s.path)) {
          existing.add(s.path);
          nextPaths.push(s.path);
        }
      }
      await commitConfig({ sharedKnowledgePaths: nextPaths });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    }
  };

  const handleExportTeam = async () => {
    setExporting(true);
    try {
      const res = await employeesApi.exportEmployeeBundle({
        employeeIds: config.memberIds,
        includeKnowledge: true,
        team: {
          name: session.title,
          mode: config.mode,
          memberIds: config.memberIds,
          leaderId: config.leaderId,
          maxRounds: config.maxRounds,
          topic: config.topic,
        },
      });
      if (!res.canceled) {
        showToast(
          t("employees.toast.exported", {
            count: res.employeeCount,
            files: res.knowledgeFileCount,
          }),
          { variant: "info" },
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setExporting(false);
    }
  };

  return (
    <aside
      className="group-inspector-drawer"
      aria-label={t("groupChat.inspector.title")}
      data-testid="group-inspector-drawer"
    >
      <div className="group-inspector-head">
        <h3 className="group-inspector-title">{t("groupChat.inspector.title")}</h3>
        <button
          type="button"
          className="emp-btn emp-btn--ghost emp-btn--sm"
          onClick={onClose}
          aria-label={t("common.close")}
        >
          <X size={15} />
        </button>
      </div>

      <div className="group-inspector-body">
        <section className="group-inspector-section">
          <span className="emp-label">{t("groupChat.inspector.topicLabel")}</span>
          <textarea
            className="emp-textarea"
            rows={3}
            value={topicDraft}
            onChange={(e) => setTopicDraft(e.target.value)}
            onBlur={() => {
              if (topicDraft.trim() !== (config.topic ?? "")) {
                void commitConfig({ topic: topicDraft.trim() || undefined });
              }
            }}
            placeholder={t("groupChat.inspector.topicPlaceholder")}
          />
        </section>

        <section className="group-inspector-section">
          <span className="emp-label">
            {t("groupChat.inspector.members")} ({config.memberIds.length})
          </span>
          {config.memberIds.map((id) => {
            const emp = byId.get(id);
            const name = emp?.displayName ?? id;
            const tone = emp?.avatarTone ?? defaultEmployeeAvatarTone(id);
            const glyph = emp?.avatarGlyph ?? defaultEmployeeAvatarGlyph(name, id);
            const isLeader = (config.leaderId ?? config.memberIds[0]) === id;
            const isMuted = mutedSet.has(id);

            return (
              <div key={id} className="group-inspector-member-row">
                <div className="group-inspector-member-info">
                  <EmployeeAvatar tone={tone} glyph={glyph} image={emp?.avatarImage} size="sm" />
                  <div className="group-inspector-member-text">
                    <span className="group-inspector-member-name">
                      {name} {isLeader ? `· ${t("groupChat.inspector.leader")}` : ""}
                    </span>
                    <span className="emp-hint">
                      {emp?.role || emp?.category || id}
                    </span>
                  </div>
                </div>
                <div className="group-inspector-member-actions">
                  <button
                    type="button"
                    className="emp-btn emp-btn--ghost emp-btn--sm"
                    title={t("groupChat.inspector.setLeader")}
                    aria-pressed={isLeader}
                    onClick={() => void commitConfig({ leaderId: id })}
                  >
                    <Crown size={13} />
                  </button>
                  <button
                    type="button"
                    className="emp-btn emp-btn--ghost emp-btn--sm"
                    title={
                      isMuted
                        ? t("groupChat.inspector.unmute")
                        : t("groupChat.inspector.mute")
                    }
                    onClick={() => toggleMute(id)}
                  >
                    {isMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                  </button>
                  <button
                    type="button"
                    className="emp-btn emp-btn--ghost emp-btn--sm"
                    title={t("groupChat.inspector.removeMember")}
                    disabled={config.memberIds.length <= MIN_GROUP_MEMBERS}
                    onClick={() => removeMember(id)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            );
          })}

          {availableToAdd.length > 0 ? (
            <select
              className="emp-select"
              defaultValue=""
              onChange={(e) => {
                if (e.target.value) {
                  addMember(e.target.value);
                  e.target.value = "";
                }
              }}
            >
              <option value="">{t("groupChat.inspector.addMember")}</option>
              {availableToAdd.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.displayName} · {e.role || e.category}
                </option>
              ))}
            </select>
          ) : null}
        </section>

        <section className="group-inspector-section">
          <span className="emp-label">{t("groupChat.inspector.maxRounds")}</span>
          <div className="group-rounds-row">
            {ROUND_PRESETS.map((n) => (
              <button
                key={n}
                type="button"
                className={cx(
                  "group-rounds-btn",
                  (config.maxRounds ?? 4) === n && "is-active",
                )}
                onClick={() => void commitConfig({ maxRounds: n })}
              >
                {t("groupChat.inspector.roundsOption", { count: n })}
              </button>
            ))}
          </div>
          <div
            className={cx(
              "group-status-pill",
              lockOwnerName && "group-status-pill--lock",
            )}
          >
            <Lock size={11} />
            <span>
              {lockOwnerName
                ? t("groupChat.inspector.writeLockActive", { name: lockOwnerName })
                : t("groupChat.inspector.writeLockIdle")}
            </span>
          </div>
        </section>

        <section className="group-inspector-section">
          <div className="employees-section-head">
            <span className="emp-label">{t("groupChat.inspector.sharedKnowledge")}</span>
            <button
              type="button"
              className="emp-btn emp-btn--sm"
              onClick={() => void handleAddSharedKnowledge()}
            >
              <FilePlus2 size={12} />
              <span>{t("groupChat.inspector.addSharedKnowledge")}</span>
            </button>
          </div>
          {(config.sharedKnowledgePaths ?? []).map((p) => (
            <div key={p} className="emp-knowledge-row">
              <span className="emp-knowledge-path" title={p}>
                {p.split(/[\\/]/).pop() || p}
              </span>
              <button
                type="button"
                className="emp-btn emp-btn--ghost emp-btn--sm"
                onClick={() =>
                  void commitConfig({
                    sharedKnowledgePaths: (config.sharedKnowledgePaths ?? []).filter(
                      (item) => item !== p,
                    ),
                  })
                }
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </section>

        <section className="group-inspector-section">
          <button
            type="button"
            className="emp-btn"
            disabled={exporting}
            onClick={() => void handleExportTeam()}
          >
            <Download size={13} />
            <span>{t("groupChat.inspector.exportTeam")}</span>
          </button>
        </section>
      </div>
    </aside>
  );
}
