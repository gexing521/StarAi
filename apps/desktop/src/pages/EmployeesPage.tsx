import { useEffect, useMemo, useState } from "react";
import { automaticEmployeeRole, employeeRoute } from "../../common/employee-routing";
import {
  GROUP_COLLABORATION_MODES,
  MAX_GROUP_MEMBERS,
  type EmployeeBundleImportPreview,
  type EmployeeProfile,
  type GroupCollaborationMode,
} from "@pi-desktop/shared";

import { compactExperts, expertCategory, EXPERT_CATEGORIES } from "../lib/expert-directory";
import {
  BookOpen,
  Brain,
  Check,
  Download,
  MessageSquare,
  Pencil,
  Plus,
  Search,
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
import { Button, Input, cx } from "../components/ui";
import { GroupCreateDialog } from "../features/chat/group/GroupCreateDialog";
import { employeesApi } from "../lib/employees-api";
import { useAppStore } from "../stores/app-store";
import { useEmployeesStore } from "../stores/employees-store";

export function EmployeesPage() {
  const { t } = useTranslation();
  const providers = useAppStore((s) => s.providers);
  const showToast = useAppStore((s) => s.showToast);
  const employees = useEmployeesStore((s) => s.employees);
  const loading = useEmployeesStore((s) => s.loading);
  const ensureLoaded = useEmployeesStore((s) => s.ensureLoaded);
  const startEmployeeChat = useEmployeesStore((s) => s.startEmployeeChat);
  const createGroupChat = useEmployeesStore((s) => s.createGroupChat);

  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [showSimilar, setShowSimilar] = useState(false);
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

  const visibleCategories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const emp of employees) {
      const cat = expertCategory(emp);
      counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    const ordered: Array<{ id: string; count: number }> = [];
    for (const id of EXPERT_CATEGORIES) {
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

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return employees.filter((emp) => {
      if (
        categoryFilter !== "all" &&
        expertCategory(emp) !== categoryFilter
      ) {
        return false;
      }
      if (!q) return true;
      const category = expertCategory(emp);
      const specialty = t(`employees.categories.${category}`, { defaultValue: category });
      const hay = `${emp.displayName} ${emp.role} ${emp.description} ${emp.id} ${specialty} ${emp.skills.join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }, [employees, categoryFilter, query, t]);
  const compact = useMemo(() => query.trim() ? matches : compactExperts(matches, selectedIds), [matches, selectedIds, query]);
  const filteredEmployees = showSimilar ? matches : compact;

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
            <Input aria-label={t("employees.directory.searchPlaceholder")}
              type="search"
              className="employees-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("employees.directory.searchPlaceholder")}
            />
          </div>
        </div>
        {compact.length < matches.length && (
          <Button type="button" variant="ghost" size="sm" className="employees-similar" aria-expanded={showSimilar}
            onClick={() => setShowSimilar(!showSimilar)}>
            {showSimilar ? t("employees.directory.collapse") : t("employees.directory.similar", { count: matches.length - compact.length })}
          </Button>
        )}
      </section>

      {loading && employees.length === 0 ? (
        <div className="emp-empty-state">
          <span>{t("common.loading")}</span>
        </div>
      ) : employees.length > 0 && !filteredEmployees.length ? (
        <div className="emp-empty-state" role="status">
          <span>{t("employees.directory.noMatches")}</span>
          <Button type="button" onClick={() => { setQuery(""); setCategoryFilter("all"); }}>{t("employees.directory.reset")}</Button>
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
            const automatic = employeeRoute(automaticEmployeeRole(emp), providers);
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
