import { useEffect, useMemo, useState } from "react";
import { employeeRoute } from "../../common/employee-routing";
import {
  starterPortrait,
  EMPLOYEE_STARTER_PRESETS,
  GROUP_COLLABORATION_MODES,
  MAX_GROUP_MEMBERS,
  STARTER_EMPLOYEE_TEAMS,
  type EmployeeBundleImportPreview,
  type EmployeeProfile,
  type GroupCollaborationMode,
  type StarterEmployeeTeam,
} from "@pi-desktop/shared";

function normalizeEmployeeCategory(raw: string | undefined): string {
  const trimmed = raw?.trim().toLowerCase() ?? "";
  if (!trimmed || trimmed === "custom" || trimmed === "builtin") return "general";
  if (trimmed === "content") return "writing";
  return trimmed;
}

const EMPLOYEE_CATEGORY_ORDER = [
  "product",
  "engineering",
  "design",
  "writing",
  "research",
  "operations",
  "general",
] as const;
import {
  BookOpen,
  Brain,
  Check,
  Download,
  MessageSquare,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Upload,
  Users,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  EmployeeAvatar,
  EmployeeAvatarCluster,
} from "../components/employees/EmployeeAvatar";
import { EmployeeEditorDrawer } from "../components/employees/EmployeeEditorDrawer";
import { EmployeeImportDialog } from "../components/employees/EmployeeImportDialog";
import { Button, Panel, cx } from "../components/ui";
import { GroupCreateDialog } from "../features/chat/group/GroupCreateDialog";
import { employeesApi } from "../lib/employees-api";
import { useAppStore } from "../stores/app-store";
import { useEmployeesStore } from "../stores/employees-store";

export function EmployeesPage() {
  const { t, i18n } = useTranslation();
  const english = i18n.language.startsWith("en");
  const providers = useAppStore((s) => s.providers);
  const showToast = useAppStore((s) => s.showToast);
  const employees = useEmployeesStore((s) => s.employees);
  const loading = useEmployeesStore((s) => s.loading);
  const loaded = useEmployeesStore((s) => s.loaded);
  const ensureLoaded = useEmployeesStore((s) => s.ensureLoaded);
  const startEmployeeChat = useEmployeesStore((s) => s.startEmployeeChat);
  const createGroupChat = useEmployeesStore((s) => s.createGroupChat);
  const createStarterTeamGroup = useEmployeesStore((s) => s.createStarterTeamGroup);
  const ensureStarterEmployees = useEmployeesStore((s) => s.ensureStarterEmployees);

  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [groupTitle, setGroupTitle] = useState("");
  const [groupMode, setGroupMode] = useState<GroupCollaborationMode>("discuss");
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [editorState, setEditorState] = useState<{
    open: boolean;
    employee: EmployeeProfile | null;
  }>({ open: false, employee: null });

  const [importState, setImportState] = useState<{
    filePath: string;
    preview: EmployeeBundleImportPreview;
  } | null>(null);

  useEffect(() => {
    void ensureLoaded();
  }, [ensureLoaded]);

  const employeesById = useMemo(
    () => new Map(employees.map((e) => [e.id, e])),
    [employees],
  );

  const visibleCategories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const emp of employees) {
      const cat = normalizeEmployeeCategory(emp.category);
      counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    const ordered: Array<{ id: string; count: number }> = [];
    for (const id of EMPLOYEE_CATEGORY_ORDER) {
      const count = counts.get(id) ?? 0;
      if (count > 0) {
        ordered.push({ id, count });
        counts.delete(id);
      }
    }
    for (const [id, count] of counts) {
      if (count > 0) ordered.push({ id, count });
    }
    return ordered;
  }, [employees]);

  useEffect(() => {
    if (
      categoryFilter !== "all" &&
      !visibleCategories.some((c) => c.id === categoryFilter)
    ) {
      setCategoryFilter("all");
    }
  }, [categoryFilter, visibleCategories]);

  const filteredEmployees = useMemo(() => {
    const q = query.trim().toLowerCase();
    return employees.filter((emp) => {
      if (
        categoryFilter !== "all" &&
        normalizeEmployeeCategory(emp.category) !== categoryFilter
      ) {
        return false;
      }
      if (!q) return true;
      const hay = `${emp.displayName} ${emp.role} ${emp.description} ${emp.id}`.toLowerCase();
      return hay.includes(q);
    });
  }, [employees, categoryFilter, query]);

  const selectedEmployees = useMemo(() => {
    const map = new Map(employees.map((e) => [e.id, e]));
    return selectedIds
      .map((id) => map.get(id))
      .filter((e): e is EmployeeProfile => Boolean(e));
  }, [employees, selectedIds]);

  const toggleSelect = (id: string) => {
    if (!selectedIds.includes(id) && selectedIds.length >= MAX_GROUP_MEMBERS) {
      showToast(t("groupChat.inspector.maxMembersHint", { max: MAX_GROUP_MEMBERS }), { variant: "info" });
      return;
    }
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleInstallAllStarters = async () => {
    setBusyAction("install-starters");
    try {
      await ensureStarterEmployees(EMPLOYEE_STARTER_PRESETS.map((p) => p.id));
      showToast(t("employees.toast.startersInstalled"), { variant: "info" });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setBusyAction(null);
    }
  };

  const handleStarterTeam = async (team: StarterEmployeeTeam) => {
    setBusyAction(`team:${team.id}`);
    try {
      await createStarterTeamGroup(team);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateCustomGroup = async () => {
    if (selectedEmployees.length < 2) return;
    setBusyAction("create-group");
    try {
      const defaultName =
        groupTitle.trim() ||
        selectedEmployees
          .slice(0, 3)
          .map((e) => e.displayName)
          .join(" · ");
      await createGroupChat({
        title: defaultName,
        memberIds: selectedEmployees.map((e) => e.id),
        leaderId: selectedEmployees[0].id,
        mode: groupMode,
        maxRounds: 4,
      });
      setSelectedIds([]);
      setGroupTitle("");
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportEmployees = async (
    ids: string[],
    teamName?: string,
    includeKnowledge = true,
  ) => {
    setBusyAction(`export:${ids.join(",")}`);
    try {
      const result = await employeesApi.exportEmployeeBundle({
        employeeIds: ids,
        includeKnowledge,
        ...(ids.length >= 2
          ? {
              team: {
                name: teamName || t("employees.defaultTeamName"),
                mode: groupMode,
                memberIds: ids,
                leaderId: ids[0],
                maxRounds: 4,
              },
            }
          : {}),
      });
      if (!result.canceled) {
        showToast(
          t("employees.toast.exported", {
            count: result.employeeCount,
            files: result.knowledgeFileCount,
          }),
          { variant: "info" },
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartImport = async () => {
    setBusyAction("import");
    try {
      const res = await employeesApi.previewImportEmployeeBundle();
      if (!res.canceled) {
        setImportState({ filePath: res.filePath, preview: res.preview });
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="route-scroll">
      <div className="employees-page" data-testid="employees-page">
      <header className="employees-header">
        <div className="employees-header-copy">
          <h1 className="employees-title">{t("employees.title")}</h1>
          <p className="employees-subtitle">{t("employees.subtitle")}</p>
        </div>
        <div className="employees-header-actions no-drag">
          <Button type="button" onClick={() => setCreatingGroup(true)} aria-haspopup="dialog">
            <Users size={14} />{t("groupChat.create.title")}
          </Button>
          <button
            type="button"
            className="emp-btn"
            disabled={busyAction !== null}
            onClick={() => void handleStartImport()}
          >
            <Upload size={14} />
            <span>{t("employees.actions.importBundle")}</span>
          </button>
          <button
            type="button"
            className="emp-btn emp-btn--primary"
            onClick={() => setEditorState({ open: true, employee: null })}
          >
            <Plus size={14} />
            <span>{t("employees.actions.newEmployee")}</span>
          </button>
        </div>
      </header>

      <section aria-label={t("employees.starterTeams.title")}>
        <div className="employees-section-head">
          <span className="employees-section-label">{t("employees.starterTeams.title")}</span>
          {loaded && EMPLOYEE_STARTER_PRESETS.some((p) => !employeesById.has(p.id)) ? (
            <button
              type="button"
              className="emp-btn emp-btn--ghost emp-btn--sm"
              disabled={busyAction !== null}
              onClick={() => void handleInstallAllStarters()}
            >
              <Sparkles size={13} />
              <span>{t("employees.starterTeams.installAll")}</span>
            </button>
          ) : null}
        </div>
        <div className="starter-teams-grid">
          {STARTER_EMPLOYEE_TEAMS.map((preset) => {
            const team = english ? { ...preset, name: preset.nameEn, description: preset.descriptionEn } : preset;
            const members = team.memberPresetIds
              .map((id) => EMPLOYEE_STARTER_PRESETS.find((p) => p.id === id))
              .filter((p) => p !== undefined)
              .map((p) => {
                const installed = employeesById.get(p.id);
                return {
                  id: p.id,
                  displayName: installed?.displayName ?? (english ? p.displayNameEn : p.displayName),
                  role: installed?.role || (english ? p.roleEn : p.role),
                  avatarTone: installed?.avatarTone ?? p.avatarTone,
                  avatarGlyph: installed?.avatarGlyph ?? p.avatarGlyph,
                  avatarImage: installed?.avatarImage ?? starterPortrait(p.id),
                };
              });
            return (
              <Panel key={team.id} className="starter-team-card">
                <header className="starter-team-top">
                  <h3 className="starter-team-name">{team.name}</h3>
                  <span className="starter-team-mode">{t(`groupChat.modes.${team.mode}`)}</span>
                </header>
                <p className="starter-team-desc">{team.description}</p>
                <ul className="starter-team-members" aria-label={team.name}>
                  {members.map(member => (
                    <li className="starter-team-member" key={member.id} data-employee-id={member.id}>
                      <EmployeeAvatar tone={member.avatarTone} glyph={member.avatarGlyph} image={member.avatarImage}
                        employeeId={member.id} size="md" />
                      <span className="starter-team-member-name" title={member.displayName}>{member.displayName}</span>
                      <span className="starter-team-member-role" title={member.role}>{member.role}</span>
                    </li>
                  ))}
                </ul>
                <footer className="starter-team-footer">
                  <span className="starter-team-meta">
                    {t("groupChat.header.memberCount", { count: members.length })}
                    {" · "}{t("employees.starterTeams.lead", { name: members.find(m => m.id === team.leaderPresetId)?.displayName })}
                  </span>
                  <Button type="button" size="sm" disabled={busyAction !== null} onClick={() => void handleStarterTeam(team)}
                    aria-label={`${t("employees.starterTeams.startGroup")} · ${team.name}`}>
                    <Users size={13} /><span>{t("employees.starterTeams.startGroup")}</span>
                  </Button>
                </footer>
              </Panel>
            );
          })}
        </div>
      </section>

      <section aria-label={t("employees.directory.title")}>
        <div className="employees-toolbar">
          <div className="employees-filter-pills" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={categoryFilter === "all"}
              className={cx("emp-filter-pill", categoryFilter === "all" && "is-active")}
              onClick={() => setCategoryFilter("all")}
            >
              <span>{t("employees.categories.all")}</span>
              <span className="emp-filter-pill-count">{employees.length}</span>
            </button>
            {visibleCategories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={categoryFilter === cat.id}
                className={cx("emp-filter-pill", categoryFilter === cat.id && "is-active")}
                onClick={() => setCategoryFilter(cat.id)}
              >
                <span>{t(`employees.categories.${cat.id}`, { defaultValue: cat.id })}</span>
                <span className="emp-filter-pill-count">{cat.count}</span>
              </button>
            ))}
          </div>
          <div className="employees-search">
            <Search size={14} className="employees-search-icon" aria-hidden />
            <input
              type="search"
              className="employees-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("employees.directory.searchPlaceholder")}
            />
          </div>
        </div>
      </section>

      {loading && employees.length === 0 ? (
        <div className="emp-empty-state">
          <span>{t("common.loading")}</span>
        </div>
      ) : filteredEmployees.length === 0 ? (
        <div className="emp-empty-state">
          <Users size={24} />
          <strong>{t("employees.directory.emptyTitle")}</strong>
          <span className="emp-hint">{t("employees.directory.emptyDesc")}</span>
          <div className="employees-header-actions">
            <button
              type="button"
              className="emp-btn emp-btn--primary"
              onClick={() => setEditorState({ open: true, employee: null })}
            >
              <Plus size={14} />
              <span>{t("employees.actions.newEmployee")}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="employees-grid">
          {filteredEmployees.map((emp) => {
            const isSelected = selectedIds.includes(emp.id);
            const automatic = !emp.model ? employeeRoute(emp.id, providers) : undefined;
            const routeName = automatic && providers.find(p => p.id === automatic.providerId)?.starAiGroup?.id;
            const shortModel = emp.model?.includes("/")
              ? emp.model.split("/").slice(1).join("/")
              : emp.model ?? automatic?.modelId;
            return (
              <article
                key={emp.id}
                className={cx(
                  "employee-card",
                  `emp-tone-${emp.avatarTone}`,
                  isSelected && "is-selected",
                )}
                data-employee-id={emp.id}
              >
                <div className="employee-card-head">
                  <EmployeeAvatar
                    tone={emp.avatarTone}
                    glyph={emp.avatarGlyph}
                    image={emp.avatarImage}
                    employeeId={emp.id}
                    size="md"
                  />
                  <div className="employee-card-ident">
                    <div className="employee-card-name-row">
                      <h3 className="employee-card-name">{emp.displayName}</h3>
                      {emp.role ? (
                        <span className={cx("emp-role-pill", `emp-tone-${emp.avatarTone}`)}>
                          {emp.role}
                        </span>
                      ) : null}
                    </div>
                    <span className="emp-hint">
                      {t(`employees.permissions.${emp.permissionPreset}`)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={cx("employee-card-select", isSelected && "is-checked")}
                    aria-pressed={isSelected}
                    aria-label={t("employees.actions.selectForGroup")}
                    title={t("employees.actions.selectForGroup")}
                    onClick={() => toggleSelect(emp.id)}
                  >
                    {isSelected ? <Check size={12} /> : null}
                  </button>
                </div>

                <p className="employee-card-desc">{emp.description}</p>

                <div className="employee-card-meta">
                  <span className="emp-meta-chip" title={emp.model || routeName || t("employees.editor.modelInherit")}>
                    {shortModel || t("employees.card.defaultModel")}
                  </span>
                  {emp.knowledgeSources.length > 0 ? (
                    <span className="emp-meta-chip">
                      <BookOpen size={11} />
                      <span>
                        {t("employees.card.knowledgeCount", {
                          count: emp.knowledgeSources.length,
                        })}
                      </span>
                    </span>
                  ) : null}
                  {emp.memoryEnabled ? (
                    <span className="emp-meta-chip">
                      <Brain size={11} />
                      <span>{t("employees.card.memoryOn")}</span>
                    </span>
                  ) : null}
                </div>

                <div className="employee-card-footer">
                  <button
                    type="button"
                    className="emp-btn emp-btn--sm"
                    onClick={() => void startEmployeeChat(emp)}
                  >
                    <MessageSquare size={13} />
                    <span>{t("employees.actions.directChat")}</span>
                  </button>
                  <div className="employee-card-footer-tools">
                    <button
                      type="button"
                      className="emp-btn emp-btn--ghost emp-btn--sm"
                      title={t("employees.actions.exportSingle")}
                      onClick={() => void handleExportEmployees([emp.id])}
                    >
                      <Download size={13} />
                    </button>
                    <button
                      type="button"
                      className="emp-btn emp-btn--ghost emp-btn--sm"
                      title={t("employees.actions.edit")}
                      onClick={() => setEditorState({ open: true, employee: emp })}
                    >
                      <Pencil size={13} />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {selectedEmployees.length >= 2 ? (
        <div className="employees-group-dock" data-testid="quick-group-bar">
          <div className="employees-group-dock-left">
            <EmployeeAvatarCluster members={selectedEmployees} size="sm" max={5} />
            <input
              className="employees-group-dock-input"
              value={groupTitle}
              onChange={(e) => setGroupTitle(e.target.value)}
              placeholder={t("employees.groupBar.namePlaceholder", {
                names: selectedEmployees
                  .slice(0, 3)
                  .map((e) => e.displayName)
                  .join(" · "),
              })}
            />
            <select
              className="employees-group-dock-select"
              value={groupMode}
              onChange={(e) => setGroupMode(e.target.value as GroupCollaborationMode)}
              aria-label={t("groupChat.modeLabel")}
            >
              {GROUP_COLLABORATION_MODES.map((m) => (
                <option key={m} value={m}>
                  {t(`groupChat.modes.${m}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="employees-group-dock-actions">
            <button
              type="button"
              className="emp-btn emp-btn--ghost emp-btn--sm"
              onClick={() => setSelectedIds([])}
            >
              {t("employees.groupBar.clear")}
            </button>
            <button
              type="button"
              className="emp-btn emp-btn--sm"
              disabled={busyAction !== null}
              onClick={() =>
                void handleExportEmployees(
                  selectedEmployees.map((e) => e.id),
                  groupTitle.trim() || undefined,
                )
              }
            >
              <Download size={13} />
              <span>{t("employees.groupBar.exportTeam")}</span>
            </button>
            <button
              type="button"
              className="emp-btn emp-btn--primary emp-btn--sm"
              disabled={busyAction !== null}
              onClick={() => void handleCreateCustomGroup()}
            >
              <Users size={13} />
              <span>
                {t("employees.groupBar.createGroup", { count: selectedEmployees.length })}
              </span>
            </button>
          </div>
        </div>
      ) : null}

      {creatingGroup && <GroupCreateDialog initialIds={selectedIds} initialTitle={groupTitle}
        initialMode={groupMode} onClose={() => setCreatingGroup(false)} />}
      {editorState.open ? (
        <EmployeeEditorDrawer
          employee={editorState.employee}
          onClose={() => setEditorState({ open: false, employee: null })}
          onSaved={() => setEditorState({ open: false, employee: null })}
        />
      ) : null}

      {importState ? (
        <EmployeeImportDialog
          filePath={importState.filePath}
          preview={importState.preview}
          onClose={() => setImportState(null)}
          onImported={() => setImportState(null)}
        />
      ) : null}
      </div>
    </div>
  );
}
