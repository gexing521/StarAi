import { useEffect, useMemo, useState } from "react";
import {
  DEFAULT_GROUP_MAX_ROUNDS,
  DEFAULT_GROUP_MAX_TURNS,
  GROUP_REPLY_POLICIES,
  GROUP_RUN_TOKEN_BUDGETS,
  MAX_GROUP_MAX_ROUNDS,
  MAX_GROUP_MAX_TURNS,
  MAX_GROUP_MEMBERS,
  MIN_ACTIVE_GROUP_MEMBERS,
  defaultEmployeeAvatarGlyph,
  defaultEmployeeAvatarTone,
  moveGroupMember,
  handoffRoundLimit,
  usesContinuousHandoff,
  type EmployeeProfile,
  type SessionSummary,
} from "@pi-desktop/shared";
import {
  ChevronDown,
  ChevronUp,
  Crown,
  Download,
  FilePlus2,
  Info,
  Plus,
  Search,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmployeeAvatar } from "../../../components/employees/EmployeeAvatar";
import { GroupArtifactsActivityPanel } from "./GroupArtifactsActivityPanel";
import { GroupLearningPanel } from "./GroupLearningPanel";
import { GroupMemoryPanel } from "./GroupMemoryPanel";
import { GroupRoutinesPanel } from "./GroupRoutinesPanel";
import { SegmentedControl, Select, cx } from "../../../components/ui";
import { employeesApi } from "../../../lib/employees-api";
import { useAppStore } from "../../../stores/app-store";
import { useEmployeesStore } from "../../../stores/employees-store";
import { GroupAvatarPicker } from "./GroupAvatarPicker";

/** Read the last run's own budgets, not the settings for the next request. */
function GroupRunStats({ sessionId }: { sessionId: string }) {
  const { t, i18n } = useTranslation();
  const run = useEmployeesStore(s => s.groupRunStates[sessionId]);
  if (!run || (!run.running && !run.turnsStarted && !run.tokensUsed)) return null;
  const round = run.continuousHandoff || !run.maxRounds
    ? t("groupChat.header.continuousRound", { round: run.round })
    : t("groupChat.header.roundProgress", { round: run.round, max: run.maxRounds });
  const used = run.turnsStarted ?? 0;
  const starts = run.continuousHandoff || !run.maxTurns
    ? t("groupChat.participation.continuousProgress", { used })
    : t("groupChat.participation.progress", { used, max: run.maxTurns });
  const compact = run.maxRunTokens ? new Intl.NumberFormat(i18n.resolvedLanguage, { notation: "compact", maximumFractionDigits: 1 }) : null;
  return (
    <section className="group-inspector-section" data-testid="group-run-stats">
      <span className="emp-label">
        {t(run.running ? "groupChat.participation.currentRun" : "groupChat.participation.latestRun")}
      </span>
      <span className="emp-hint">{round} · {starts}</span>
      {compact && run.maxRunTokens ? (
        <span className="emp-hint">{t("groupChat.participation.tokenProgress", {
          used: compact.format(run.tokensUsed ?? 0), max: compact.format(run.maxRunTokens),
        })}</span>
      ) : null}
    </section>
  );
}

export function GroupInspectorDrawer({
  session,
  onClose,
}: {
  session: SessionSummary;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const compactNumber = new Intl.NumberFormat(i18n.resolvedLanguage, { notation: "compact" });
  const employees = useEmployeesStore((s) => s.employees);
  const loaded = useEmployeesStore((s) => s.loaded);
  const updateGroupConfig = useEmployeesStore((s) => s.updateGroupConfig);
  const groupRunning = useEmployeesStore((s) => s.groupRunStates[session.id]?.running);
  const sessionRunning = useAppStore((s) => s.runningSessions[session.id]);
  const setPage = useAppStore((s) => s.setPage);
  const showToast = useAppStore((s) => s.showToast);

  const config = session.groupConfig;
  const [drawerTab, setDrawerTab] = useState<"settings" | "artifacts" | "activity" | "routines">("settings");
  const [topicDraft, setTopicDraft] = useState(config?.topic ?? "");
  const [addSearch, setAddSearch] = useState("");
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!loaded) void useEmployeesStore.getState().ensureLoaded();
  }, [loaded]);

  useEffect(() => {
    setTopicDraft(config?.topic ?? "");
  }, [session.id, config?.topic]);

  const byId = useMemo(() => {
    const map = new Map<string, EmployeeProfile>();
    for (const emp of employees) map.set(emp.id, emp);
    return map;
  }, [employees]);

  if (!config) return null;

  const continuous = usesContinuousHandoff(config);
  const mutedSet = new Set(config.mutedIds ?? []);
  const availableToAdd = employees.filter((e) => !config.memberIds.includes(e.id));
  const filteredAvailable = availableToAdd.filter((e) => {
    const q = addSearch.trim().toLowerCase();
    if (!q) return true;
    return `${e.displayName} ${e.role} ${e.id} ${e.description}`.toLowerCase().includes(q);
  });

  const commitConfig = async (patch: Partial<typeof config>) => {
    try {
      const latest = useAppStore.getState().sessions.find((s) => s.id === session.id)?.groupConfig;
      if (!latest) return false;
      await updateGroupConfig(session.id, { ...latest, ...patch });
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
      return false;
    }
  };

  const toggleMute = (id: string) => {
    const next = mutedSet.has(id)
      ? (config.mutedIds ?? []).filter((m) => m !== id)
      : [...(config.mutedIds ?? []), id];
    void commitConfig({ mutedIds: next });
  };

  // Order decides handoff stages and crew order; always move from the latest saved order.
  const moveMember = (id: string, offset: -1 | 1) => {
    const latest = useAppStore.getState().sessions.find((s) => s.id === session.id)?.groupConfig;
    if (!latest) return;
    const next = moveGroupMember(latest, id, offset);
    if (next !== latest) void commitConfig({ memberIds: next.memberIds, leaderId: next.leaderId });
  };

  const removeMember = async (id: string) => {
    if (config.memberIds.length <= MIN_ACTIVE_GROUP_MEMBERS) {
      showToast(t("groupChat.inspector.minMembersHint"), { variant: "info" });
      return;
    }
    const name = byId.get(id)?.displayName ?? id;
    const nextMembers = config.memberIds.filter((m) => m !== id);
    const nextLeader = config.leaderId === id ? nextMembers[0] : config.leaderId;
    const nextMuted = (config.mutedIds ?? []).filter((m) => m !== id);
    const ok = await commitConfig({
      memberIds: nextMembers,
      leaderId: nextLeader,
      mutedIds: nextMuted,
    });
    if (ok) {
      showToast(t("groupChat.inspector.memberRemovedToast", { name }), { variant: "info" });
    }
  };

  const addMember = async (emp: EmployeeProfile) => {
    if (config.memberIds.includes(emp.id)) return;
    if (config.memberIds.length >= MAX_GROUP_MEMBERS) {
      showToast(t("groupChat.inspector.maxMembersHint", { max: MAX_GROUP_MEMBERS }), {
        variant: "info",
      });
      return;
    }
    const ok = await commitConfig({ memberIds: [...config.memberIds, emp.id] });
    if (ok) {
      showToast(t("groupChat.inspector.memberAddedToast", { name: emp.displayName }), {
        variant: "info",
      });
    }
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

      <div className="group-inspector-tabs">
        <SegmentedControl
          label={t("groupChat.inspector.title")}
          value={drawerTab}
          onChange={setDrawerTab}
          options={[
            { value: "settings", label: t("groupChat.inspector.tabs.settings") },
            { value: "artifacts", label: t("groupChat.inspector.tabs.artifacts") },
            { value: "activity", label: t("groupChat.inspector.tabs.activity") },
            { value: "routines", label: t("groupChat.inspector.tabs.routines") },
          ]}
        />
      </div>

      <div className="group-inspector-body">
        {drawerTab === "routines" ? (
          <GroupRoutinesPanel session={session} />
        ) : drawerTab !== "settings" ? (
          <GroupArtifactsActivityPanel sessionId={session.id} view={drawerTab} byId={byId} />
        ) : (
        <>
        <GroupRunStats sessionId={session.id} />
        {/* Saved titles have no provenance flag. Keep member lists out of image prompts even after roster changes. */}
        <GroupAvatarPicker key={session.id} title={session.title} image={config.avatarImage}
          generationTitle={session.title.includes(" · ") ? "" : session.title}
          onChange={(avatarImage) => commitConfig({ avatarImage })} />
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

        <GroupMemoryPanel key={session.id} sessionId={session.id} config={config} commit={commitConfig} />
        <GroupLearningPanel key={`learn-${session.id}`} session={session} config={config} byId={byId} />

        <section className="group-inspector-section">
          <span className="emp-label">
            {t("groupChat.inspector.members")} ({config.memberIds.length})
          </span>
          {config.memberIds.map((id, index) => {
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
                    title={t("groupChat.inspector.moveUp")}
                    disabled={index === 0}
                    data-testid={`group-move-up-${id}`}
                    onClick={() => moveMember(id, -1)}
                  >
                    <ChevronUp size={13} />
                  </button>
                  <button
                    type="button"
                    className="emp-btn emp-btn--ghost emp-btn--sm"
                    title={t("groupChat.inspector.moveDown")}
                    disabled={index === config.memberIds.length - 1}
                    data-testid={`group-move-down-${id}`}
                    onClick={() => moveMember(id, 1)}
                  >
                    <ChevronDown size={13} />
                  </button>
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
                    title={
                      config.memberIds.length <= MIN_ACTIVE_GROUP_MEMBERS
                        ? t("groupChat.inspector.minMembersHint")
                        : t("groupChat.inspector.removeMember")
                    }
                    disabled={config.memberIds.length <= MIN_ACTIVE_GROUP_MEMBERS}
                    onClick={() => void removeMember(id)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            );
          })}

          <div className="group-inspector-adder">
            <div className="employees-section-head">
              <span className="emp-label">
                {t("groupChat.inspector.availableToAdd")} ({availableToAdd.length})
              </span>
              <button
                type="button"
                className="emp-btn emp-btn--ghost emp-btn--sm"
                onClick={() => setPage("employees")}
              >
                <Plus size={12} />
                <span>{t("groupChat.inspector.createEmployeeLink")}</span>
              </button>
            </div>
            {availableToAdd.length > 0 ? (
              <>
                <div className="group-member-picker-search">
                  <Search size={12} />
                  <input
                    type="text"
                    value={addSearch}
                    onChange={(e) => setAddSearch(e.target.value)}
                    placeholder={t("groupChat.inspector.searchMemberPlaceholder")}
                    aria-label={t("groupChat.inspector.searchMemberPlaceholder")}
                  />
                </div>
                <div className="group-inspector-adder-list">
                  {filteredAvailable.length === 0 ? (
                    <div className="group-member-picker-empty">
                      {t("groupChat.inspector.noMatchingEmployees")}
                    </div>
                  ) : (
                    filteredAvailable.map((emp) => (
                      <div key={emp.id} className="group-inspector-member-row">
                        <div className="group-inspector-member-info">
                          <EmployeeAvatar
                            tone={emp.avatarTone}
                            glyph={emp.avatarGlyph}
                            image={emp.avatarImage}
                            size="xs"
                          />
                          <div className="group-inspector-member-text">
                            <span className="group-inspector-member-name">{emp.displayName}</span>
                            <span className="emp-hint">{emp.role || emp.category}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="emp-btn emp-btn--primary emp-btn--sm"
                          disabled={config.memberIds.length >= MAX_GROUP_MEMBERS}
                          onClick={() => void addMember(emp)}
                        >
                          <Plus size={12} />
                          <span>{t("groupChat.inspector.addAction")}</span>
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : (
              <div className="group-member-picker-empty">
                {t("groupChat.inspector.allAddedHint")}
              </div>
            )}
          </div>
        </section>

        <section className="group-inspector-section group-participation-settings">
          {config.mode === "discuss" ? (
            <>
              <label className="group-policy-field">
                <span className="emp-label">{t("groupChat.participation.policy")}</span>
                <Select
                  value={config.replyPolicy ?? "smart"}
                  onChange={(event) => {
                    const replyPolicy = GROUP_REPLY_POLICIES.find((p) => p === event.target.value);
                    if (replyPolicy) void commitConfig({ replyPolicy });
                  }}
                >
                  {GROUP_REPLY_POLICIES.map((p) => (
                    <option key={p} value={p}>{t(`groupChat.participation.policies.${p}`)}</option>
                  ))}
                </Select>
              </label>
              <span className="emp-hint">{t(`groupChat.participation.hints.${config.replyPolicy ?? "smart"}`)}</span>
            </>
          ) : null}
          {config.mode === "handoff" ? (
            <>
              <label className="group-policy-field">
                <span className="emp-label">{t("groupChat.participation.handoffRounds")}</span>
                <Select
                  data-testid="group-continuous-handoff"
                  value={continuous ? "continuous" : "standard"}
                  disabled={groupRunning || sessionRunning}
                  onChange={(event) => void commitConfig({ continuousHandoff: event.target.value === "continuous" })}
                >
                  <option value="standard">{t("groupChat.participation.standardHandoff")}</option>
                  <option value="continuous">{t("groupChat.participation.continuousHandoff")}</option>
                </Select>
              </label>
              <span className="emp-hint">
                {continuous ? t("groupChat.participation.continuousHint") : t("groupChat.participation.standardHint", {
                  rounds: Math.min(config.maxTurns ?? DEFAULT_GROUP_MAX_TURNS, handoffRoundLimit(
                    config.memberIds.filter(id => !mutedSet.has(id) && byId.get(id)?.enabled !== false).length,
                  )),
                })}
              </span>
            </>
          ) : (
            <label className="group-policy-field">
              <span className="emp-label">{t("groupChat.inspector.maxRounds")}</span>
              <Select value={config.maxRounds ?? DEFAULT_GROUP_MAX_ROUNDS}
                onChange={(event) => void commitConfig({ maxRounds: Number(event.target.value) })}>
                {Array.from({ length: MAX_GROUP_MAX_ROUNDS }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
              </Select>
            </label>
          )}
          {!continuous && (
            <>
              <label className="group-policy-field">
                <span className="emp-label">{t("groupChat.participation.maxTurns")}</span>
                <Select value={config.maxTurns ?? DEFAULT_GROUP_MAX_TURNS}
                  onChange={(event) => void commitConfig({ maxTurns: Number(event.target.value) })}>
                  {Array.from({ length: MAX_GROUP_MAX_TURNS }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
                </Select>
              </label>
              <span className="emp-hint">{t("groupChat.participation.budgetHint")}</span>
            </>
          )}
          <label className="group-policy-field">
            <span className="emp-label">{t("groupChat.participation.maxRunTokens")}</span>
            <Select value={config.maxRunTokens ?? 0} data-testid="group-token-budget"
              onChange={(event) => void commitConfig({ maxRunTokens: Number(event.target.value) || undefined })}>
              {GROUP_RUN_TOKEN_BUDGETS.map((budget) => (
                <option key={budget} value={budget}>
                  {budget ? compactNumber.format(budget) : t("groupChat.participation.tokenBudgetOff")}
                </option>
              ))}
            </Select>
          </label>
          <span className="emp-hint">{t("groupChat.participation.tokenBudgetHint")}</span>
          <span className="emp-hint"><Info size={12} /> {t("groupChat.toolLimit")}</span>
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
        </>
        )}
      </div>
    </aside>
  );
}
