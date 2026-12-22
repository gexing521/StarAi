import { useEffect, useState } from "react";
import {
  DEFAULT_EMPLOYEE_THINKING_LEVEL,
  effectiveStarterBody,
  starterPortrait,
  findEmployeeStarterPreset,
  EMPLOYEE_AVATAR_STYLES,
  EMPLOYEE_AVATAR_TONES,
  EMPLOYEE_PERMISSION_PRESETS,
  EMPLOYEE_STARTER_PRESETS,
  defaultEmployeeAvatarGlyph,
  toolsForEmployeePermissionPreset,
  type EmployeeAvatarStyle,
  type EmployeeAvatarTone,
  type EmployeeKnowledgeSource,
  type EmployeePermissionPreset,
  type EmployeeProfile,
  type UserSubagentInput,
} from "@pi-desktop/shared";

const EMPLOYEE_CATEGORY_LIST = [
  "product",
  "engineering",
  "design",
  "writing",
  "research",
  "operations",
  "general",
] as const;
import {
  FilePlus2,
  FolderPlus,
  ImagePlus,
  Loader2,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/api";
import { employeesApi } from "../../lib/employees-api";
import { ModalLayer } from "../../lib/portal-visibility";
import { useAppStore } from "../../stores/app-store";
import { useEmployeesStore } from "../../stores/employees-store";
import { EmployeeCapabilitiesSection } from "./EmployeeCapabilitiesSection";
import { cx, Select } from "../ui";
import { EmployeeAvatar } from "./EmployeeAvatar";
import { EmployeeModelPicker } from "./EmployeeModelPicker";

type EditorTab = "identity" | "knowledge" | "model";

function slugifyEmployeeId(displayName: string, fallback = "employee"): string {
  const ascii = displayName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  if (ascii && /^[a-z0-9]/.test(ascii)) return ascii;
  return `${fallback}-${Date.now().toString(36).slice(-5)}`;
}

export function EmployeeEditorDrawer({
  employee,
  onClose,
  onSaved,
}: {
  /** Pass null/undefined to create a new employee. */
  employee: EmployeeProfile | null;
  onClose: () => void;
  onSaved: (saved: EmployeeProfile) => void;
}) {
  const { t, i18n } = useTranslation();
  const english = i18n.language.startsWith("en");
  const starter = employee && findEmployeeStarterPreset(employee.id);
  const isEditing = Boolean(employee);
  const showToast = useAppStore((s) => s.showToast);
  const createEmployee = useEmployeesStore((s) => s.createEmployee);
  const updateEmployee = useEmployeesStore((s) => s.updateEmployee);
  const removeEmployee = useEmployeesStore((s) => s.removeEmployee);

  const initialCategory =
    employee?.category === "content"
      ? "writing"
      : employee?.category &&
          (EMPLOYEE_CATEGORY_LIST as readonly string[]).includes(employee.category)
        ? employee.category
        : "general";

  const [tab, setTab] = useState<EditorTab>("identity");
  const [displayName, setDisplayName] = useState(employee?.displayName ?? "");
  const [role, setRole] = useState(employee?.role ?? "");
  const [category, setCategory] = useState(initialCategory);
  const [avatarTone, setAvatarTone] = useState<EmployeeAvatarTone>(
    employee?.avatarTone ?? "indigo",
  );
  const [avatarGlyph, setAvatarGlyph] = useState(employee?.avatarGlyph ?? "");
  const [avatarImage, setAvatarImage] = useState(employee?.avatarImage ?? "");
  const [avatarPreviewUrl, setAvatarPreviewUrl] = useState<string | null>(null);
  const [avatarPrompt, setAvatarPrompt] = useState("");
  const [avatarStyle, setAvatarStyle] = useState<EmployeeAvatarStyle>("default");
  const [generatingAvatar, setGeneratingAvatar] = useState(false);
  const [description, setDescription] = useState(employee?.description ?? "");
  const [body, setBody] = useState("");
  const [knowledgeSources, setKnowledgeSources] = useState<EmployeeKnowledgeSource[]>(
    employee?.knowledgeSources ?? [],
  );
  const [knowledgeStats, setKnowledgeStats] = useState<{ count: number; bytes: number } | null>(
    null,
  );
  const [memoryEnabled, setMemoryEnabled] = useState(employee?.memoryEnabled ?? true);
  const [memoryContent, setMemoryContent] = useState("");
  const [memoryDirty, setMemoryDirty] = useState(false);
  const [skills, setSkills] = useState<string[]>(employee?.skills ?? []);
  const [mcpServers, setMcpServers] = useState<string[]>(employee?.mcpServers ?? []);
  const [modelPin, setModelPin] = useState(employee?.model ?? "");
  const [thinkingLevel, setThinkingLevel] = useState<string>(employee ? employee.thinkingLevel ?? "" : DEFAULT_EMPLOYEE_THINKING_LEVEL);
  const [permissionPreset, setPermissionPreset] = useState<EmployeePermissionPreset>(
    employee?.permissionPreset ?? "auto",
  );
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Load existing SOUL body and isolated memory when editing.
  useEffect(() => {
    if (!employee) return;
    let cancelled = false;
    void api.readUserSubagent(employee.id).then((res) => {
      if (!cancelled && typeof res?.body === "string") setBody(effectiveStarterBody(employee.id, res.body));
    });
    void employeesApi
      .getEmployeeMemory(employee.id)
      .then((mem) => {
        if (!cancelled) setMemoryContent(mem?.content ?? "");
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [employee]);

  // Index knowledge sources whenever they change so user sees live file count & size.
  useEffect(() => {
    if (!knowledgeSources.length) {
      setKnowledgeStats(null);
      return;
    }
    let cancelled = false;
    void employeesApi
      .indexEmployeeKnowledge(knowledgeSources)
      .then((res) => {
        if (!cancelled) {
          setKnowledgeStats({ count: res.entries.length, bytes: res.totalBytes });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [knowledgeSources]);

  const effectiveGlyph =
    avatarGlyph.trim() || defaultEmployeeAvatarGlyph(displayName || role || "A", "emp");
  const activeAvatarSrc = avatarPreviewUrl || avatarImage || undefined;

  const handleGenerateAvatar = async () => {
    if (generatingAvatar) return;
    setGeneratingAvatar(true);
    try {
      const targetId = employee?.id ?? slugifyEmployeeId(displayName.trim() || role.trim() || "employee");
      const res = await employeesApi.generateEmployeeAvatar({
        employeeId: targetId,
        displayName: displayName.trim() || undefined,
        role: role.trim() || undefined,
        description: description.trim() || undefined,
        prompt: avatarPrompt.trim() || undefined,
        style: avatarStyle,
      });
      setAvatarImage(res.avatarImage);
      setAvatarPreviewUrl(res.dataUrl);
      showToast(t("employees.editor.avatarGeneratedToast"), { variant: "info" });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setGeneratingAvatar(false);
    }
  };

  const handlePickAvatarFile = async () => {
    if (generatingAvatar) return;
    try {
      const targetId = employee?.id ?? slugifyEmployeeId(displayName.trim() || role.trim() || "employee");
      const res = await employeesApi.pickEmployeeAvatarFile(targetId);
      if (!res.canceled) {
        setAvatarImage(res.avatarImage);
        setAvatarPreviewUrl(res.dataUrl);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    }
  };

  const handleResetAvatarImage = () => {
    setAvatarImage("");
    setAvatarPreviewUrl(null);
  };

  const applyStarterPreset = (presetId: string) => {
    const preset = EMPLOYEE_STARTER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setDisplayName(english ? preset.displayNameEn : preset.displayName);
    setRole(english ? preset.roleEn : preset.role);
    setCategory(preset.category === "content" ? "writing" : preset.category);
    setAvatarTone(preset.avatarTone);
    setAvatarGlyph(preset.avatarGlyph);
    if (!avatarPreviewUrl) setAvatarImage(starterPortrait(preset.id) ?? "");
    setDescription(english ? preset.descriptionEn : preset.description);
    setBody(preset.body);
    setPermissionPreset(preset.permissionPreset);
    setThinkingLevel(preset.thinkingLevel);
    setMemoryEnabled(true);
  };

  const handlePickKnowledge = async (kind: "file" | "folder") => {
    try {
      const picked = await employeesApi.pickKnowledgePaths(kind);
      if (picked.canceled || !picked.sources.length) return;
      setKnowledgeSources((prev) => {
        const seen = new Set(prev.map((s) => s.path));
        const merged = [...prev];
        for (const item of picked.sources) {
          if (!seen.has(item.path)) {
            seen.add(item.path);
            merged.push(item);
          }
        }
        return merged;
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    }
  };

  const handleSave = async () => {
    const trimmedName = displayName.trim();
    if (!trimmedName) {
      showToast(t("employees.validation.nameRequired"), { variant: "error" });
      setTab("identity");
      return;
    }
    const trimmedDesc =
      description.trim() || role.trim() || `${trimmedName} — StarAI AI Employee`;

    setSaving(true);
    try {
      const targetId = employee?.id ?? slugifyEmployeeId(trimmedName);
      const payload: Omit<UserSubagentInput, "id"> = {
        name: targetId,
        displayName: trimmedName,
        role: role.trim() || undefined,
        category,
        avatarTone,
        avatarGlyph: effectiveGlyph,
        avatarImage: avatarImage.trim(),
        description: trimmedDesc,
        body: body.trim() || `你是 ${trimmedName}（${role.trim() || "专业顾问"}）。${trimmedDesc}`,
        permissionPreset,
        tools: employee?.permissionPreset === permissionPreset
          ? [...employee.tools]
          : toolsForEmployeePermissionPreset(permissionPreset),
        ...(modelPin.trim() ? { model: modelPin.trim() } : { model: "" }),
        thinkingLevel: thinkingLevel as UserSubagentInput["thinkingLevel"],
        knowledgeSources,
        memoryEnabled,
        skills,
        mcpServers,
      };

      const saved = employee
        ? await updateEmployee(employee.id, payload)
        : await createEmployee({ id: targetId, ...payload });

      if (memoryEnabled && memoryDirty) {
        await employeesApi.saveEmployeeMemory(saved.id, memoryContent).catch(() => {});
      }

      showToast(
        isEditing ? t("employees.toast.updated") : t("employees.toast.created"),
        { variant: "info" },
      );
      onSaved(saved);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!employee) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setSaving(true);
    try {
      await removeEmployee(employee.id);
      showToast(t("employees.toast.deleted"), { variant: "info" });
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalLayer>
      <div
        className="emp-overlay"
        role="dialog"
        aria-modal="true"
        aria-label={isEditing ? t("employees.editor.editTitle") : t("employees.editor.newTitle")}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="emp-drawer">
          <div className="emp-drawer-header">
            <div className="emp-drawer-preview">
              <EmployeeAvatar
                tone={avatarTone}
                glyph={effectiveGlyph}
                image={activeAvatarSrc}
                employeeId={employee?.id}
                size="lg"
              />
            <div className="employee-card-ident">
              <div className="employee-card-name-row">
                <h2 className="employee-card-name">
                  {displayName.trim() || t("employees.editor.untitled")}
                </h2>
                {role.trim() ? (
                  <span className={cx("emp-role-pill", `emp-tone-${avatarTone}`)}>
                    {role.trim()}
                  </span>
                ) : null}
              </div>
              <span className="emp-hint">
                {isEditing ? t("employees.editor.editSubtitle") : t("employees.editor.newSubtitle")}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="emp-btn emp-btn--ghost emp-btn--sm"
            onClick={onClose}
            aria-label={t("common.close")}
          >
            <X size={16} />
          </button>
        </div>

        <div className="emp-drawer-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "identity"}
            className={cx("emp-tab-btn", tab === "identity" && "is-active")}
            onClick={() => setTab("identity")}
          >
            {t("employees.editor.tabIdentity")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "knowledge"}
            className={cx("emp-tab-btn", tab === "knowledge" && "is-active")}
            onClick={() => setTab("knowledge")}
          >
            {t("employees.editor.tabKnowledge")}
            {knowledgeSources.length > 0 ? ` (${knowledgeSources.length})` : ""}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "model"}
            className={cx("emp-tab-btn", tab === "model" && "is-active")}
            onClick={() => setTab("model")}
          >
            {t("employees.editor.tabModel")}
          </button>
        </div>

        <div className="emp-drawer-body">
          {tab === "identity" && (
            <>
              {!isEditing && (
                <div className="emp-field">
                  <label className="emp-label">{t("employees.editor.presetLabel")}</label>
                  <select
                    className="emp-select"
                    defaultValue=""
                    onChange={(e) => {
                      if (e.target.value) applyStarterPreset(e.target.value);
                    }}
                  >
                    <option value="">{t("employees.editor.presetPlaceholder")}</option>
                    {EMPLOYEE_STARTER_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {english ? p.displayNameEn : p.displayName} · {english ? p.roleEn : p.role}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="emp-field-row">
                <div className="emp-field">
                  <label className="emp-label">{t("employees.editor.name")}</label>
                  <input
                    className="emp-input"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder={t("employees.editor.namePlaceholder")}
                  />
                </div>
                <div className="emp-field">
                  <label className="emp-label">{t("employees.editor.role")}</label>
                  <input
                    className="emp-input"
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                    placeholder={t("employees.editor.rolePlaceholder")}
                  />
                </div>
              </div>

              <div className="emp-field-row">
                <div className="emp-field">
                  <label className="emp-label">{t("employees.editor.category")}</label>
                  <select
                    className="emp-select"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                  >
                    {EMPLOYEE_CATEGORY_LIST.map((cat) => (
                      <option key={cat} value={cat}>
                        {t(`employees.categories.${cat}`, { defaultValue: cat })}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="emp-field">
                  <label className="emp-label">{t("employees.editor.glyph")}</label>
                  <input
                    className="emp-input"
                    value={avatarGlyph}
                    maxLength={2}
                    onChange={(e) => setAvatarGlyph(e.target.value)}
                    placeholder={effectiveGlyph}
                  />
                </div>
              </div>

              <div className="emp-avatar-studio" data-testid="employee-avatar-studio">
                <div className="emp-avatar-studio-top">
                  <EmployeeAvatar
                    tone={avatarTone}
                    glyph={effectiveGlyph}
                    image={activeAvatarSrc}
                    employeeId={employee?.id}
                    size="xl"
                  />
                  <div className="emp-avatar-studio-copy">
                    <div className="emp-avatar-studio-title-row">
                      <span className="emp-label">{t("employees.editor.avatarStudioTitle")}</span>
                      {activeAvatarSrc ? (
                        <button
                          type="button"
                          className="emp-btn emp-btn--ghost emp-btn--sm"
                          disabled={generatingAvatar}
                          onClick={handleResetAvatarImage}
                        >
                          <RotateCcw size={12} />
                          <span>{t("employees.editor.avatarReset")}</span>
                        </button>
                      ) : null}
                    </div>
                    <span className="emp-hint">{t("employees.editor.avatarStudioHint")}</span>
                  </div>
                </div>

                <input
                  className="emp-input"
                  value={avatarPrompt}
                  disabled={generatingAvatar}
                  onChange={(e) => setAvatarPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleGenerateAvatar();
                    }
                  }}
                  placeholder={t("employees.editor.avatarPromptPlaceholder")}
                />

                <div className="emp-avatar-style-chips" role="radiogroup" aria-label={t("employees.editor.avatarStyleLabel")}>
                  {EMPLOYEE_AVATAR_STYLES.map((style) => (
                    <button
                      key={style}
                      type="button"
                      role="radio"
                      aria-checked={avatarStyle === style}
                      disabled={generatingAvatar}
                      className={cx(
                        "emp-avatar-style-chip",
                        avatarStyle === style && "is-active",
                      )}
                      onClick={() => setAvatarStyle(style)}
                    >
                      {t(`employees.editor.avatarStyles.${style}`)}
                    </button>
                  ))}
                </div>

                <div className="emp-avatar-studio-actions">
                  <button
                    type="button"
                    className="emp-btn emp-btn--primary emp-btn--sm"
                    disabled={generatingAvatar || saving}
                    onClick={() => void handleGenerateAvatar()}
                    data-testid="generate-avatar-btn"
                  >
                    {generatingAvatar ? (
                      <Loader2 size={13} className="emp-spin" />
                    ) : (
                      <Sparkles size={13} />
                    )}
                    <span>
                      {generatingAvatar
                        ? t("employees.editor.avatarGenerating")
                        : t("employees.editor.avatarGenerate")}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="emp-btn emp-btn--sm"
                    disabled={generatingAvatar || saving}
                    onClick={() => void handlePickAvatarFile()}
                  >
                    <ImagePlus size={13} />
                    <span>{t("employees.editor.avatarUpload")}</span>
                  </button>
                </div>
              </div>

              <div className="emp-field">
                <label className="emp-label">{t("employees.editor.avatarTone")}</label>
                <div className="emp-tone-swatches">
                  {EMPLOYEE_AVATAR_TONES.map((tone) => (
                    <button
                      key={tone}
                      type="button"
                      className={cx(
                        "emp-tone-swatch",
                        `emp-tone-${tone}`,
                        avatarTone === tone && "is-active",
                      )}
                      onClick={() => setAvatarTone(tone)}
                      aria-label={tone}
                      title={tone}
                    />
                  ))}
                </div>
              </div>

              <div className="emp-field">
                <label className="emp-label">{t("employees.editor.description")}</label>
                <input
                  className="emp-input"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t("employees.editor.descriptionPlaceholder")}
                />
              </div>

              <div className="emp-field">
                <label className="emp-label">{t("employees.editor.soulLabel")}</label>
                <span className="emp-hint">{t("employees.editor.soulHint")}</span>
                <textarea
                  className="emp-textarea"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder={t("employees.editor.soulPlaceholder")}
                />
              </div>
            </>
          )}

          {tab === "knowledge" && (
            <>
              <div className="emp-field">
                <div className="employees-section-head">
                  <label className="emp-label">{t("employees.editor.knowledgeTitle")}</label>
                  <div className="employees-header-actions">
                    <button
                      type="button"
                      className="emp-btn emp-btn--sm"
                      onClick={() => void handlePickKnowledge("file")}
                    >
                      <FilePlus2 size={13} />
                      <span>{t("employees.editor.addFiles")}</span>
                    </button>
                    <button
                      type="button"
                      className="emp-btn emp-btn--sm"
                      onClick={() => void handlePickKnowledge("folder")}
                    >
                      <FolderPlus size={13} />
                      <span>{t("employees.editor.addFolder")}</span>
                    </button>
                  </div>
                </div>
                <span className="emp-hint">{t("employees.editor.knowledgeHint")}</span>

                {knowledgeStats ? (
                  <span className="emp-hint">
                    {t("employees.editor.knowledgeStats", {
                      count: knowledgeStats.count,
                      kb: Math.max(1, Math.round(knowledgeStats.bytes / 1024)),
                    })}
                  </span>
                ) : null}

                {knowledgeSources.length === 0 ? (
                  <div className="emp-empty-state">
                    <span>{t("employees.editor.noKnowledge")}</span>
                  </div>
                ) : (
                  <div className="emp-knowledge-list">
                    {knowledgeSources.map((src, idx) => (
                      <div key={src.path} className="emp-knowledge-row">
                        <div className="emp-knowledge-info">
                          <span className="emp-knowledge-label">{src.label}</span>
                          <span className="emp-knowledge-path" title={src.path}>
                            {src.path}
                          </span>
                        </div>
                        <label className="emp-hint">
                          <input
                            type="checkbox"
                            checked={src.alwaysOn === true}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setKnowledgeSources((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, alwaysOn: checked } : item,
                                ),
                              );
                            }}
                          />{" "}
                          {t("employees.editor.alwaysOn")}
                        </label>
                        <button
                          type="button"
                          className="emp-btn emp-btn--ghost emp-btn--sm"
                          onClick={() =>
                            setKnowledgeSources((prev) => prev.filter((_, i) => i !== idx))
                          }
                          aria-label={t("groupChat.inspector.removeMember")}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="emp-field">
                <label className="emp-label">
                  <input
                    type="checkbox"
                    checked={memoryEnabled}
                    onChange={(e) => setMemoryEnabled(e.target.checked)}
                  />{" "}
                  {t("employees.editor.memoryEnable")}
                </label>
                <span className="emp-hint">{t("employees.editor.memoryHint")}</span>
                {memoryEnabled && isEditing ? (
                  <textarea className="emp-textarea" value={memoryContent} onChange={(e) => { setMemoryContent(e.target.value); setMemoryDirty(true); }} placeholder={t("employees.editor.memoryPlaceholder")} />
                ) : null}
              </div>
              <EmployeeCapabilitiesSection skills={skills} mcpServers={mcpServers} onChangeSkills={setSkills} onChangeMcpServers={setMcpServers} />
            </>
          )}

          {tab === "model" && (
            <>
              <div className="emp-field">
                <label className="emp-label">{t("employees.editor.modelLabel")}</label>
                <span className="emp-hint">{t(starter ? "employees.editor.modelRoleHint" : "employees.editor.modelHint")}</span>
                <EmployeeModelPicker
                  value={modelPin}
                  employeeId={starter?.id}
                  disabled={saving}
                  onChange={setModelPin}
                />
              </div>

              <div className="emp-field">
                <label className="emp-label">{t("employees.editor.thinkingLabel")}</label>
                <Select
                  aria-label={t("employees.editor.thinkingLabel")}
                  className="emp-select"
                  value={thinkingLevel}
                  onChange={(e) => setThinkingLevel(e.target.value)}
                >
                  <option value="">{t("employees.editor.thinkingInherit")}</option>
                  <option value="off">Off</option>
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="xhigh">XHigh</option>
                  <option value="max">{t("employees.editor.thinkingMax")}</option>
                </Select>
              </div>

              <div className="emp-field">
                <label className="emp-label">{t("employees.editor.permissionLabel")}</label>
                <span className="emp-hint">{t("employees.editor.permissionHint")}</span>
                <div className="emp-perm-grid">
                  {EMPLOYEE_PERMISSION_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={cx(
                        "emp-perm-card",
                        permissionPreset === preset && "is-active",
                      )}
                      onClick={() => setPermissionPreset(preset)}
                    >
                      <span className="emp-perm-card-title">
                        {t(`employees.permissions.${preset}`)}
                      </span>
                      <span className="emp-perm-card-desc">
                        {t(`employees.permissions.${preset}Desc`)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        <div className="emp-drawer-footer">
          <div>
            {isEditing ? (
              <button
                type="button"
                className="emp-btn emp-btn--danger emp-btn--sm"
                disabled={saving}
                onClick={() => void handleDelete()}
              >
                {confirmDelete ? t("employees.editor.confirmDelete") : t("employees.editor.delete")}
              </button>
            ) : null}
          </div>
          <div className="employees-header-actions">
            <button type="button" className="emp-btn" onClick={onClose} disabled={saving}>
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="emp-btn emp-btn--primary"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {saving ? t("common.saving") : t("common.save")}
            </button>
          </div>
        </div>
        </div>
      </div>
    </ModalLayer>
  );
}
