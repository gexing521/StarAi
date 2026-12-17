import { useState } from "react";
import type { EmployeeBundleImportPreview } from "@pi-desktop/shared";
import { AlertTriangle, FileText, ShieldAlert, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { employeesApi } from "../../lib/employees-api";
import { useAppStore } from "../../stores/app-store";
import { useEmployeesStore } from "../../stores/employees-store";
import { cx } from "../ui";
import { EmployeeAvatar } from "./EmployeeAvatar";

export function EmployeeImportDialog({
  filePath,
  preview,
  onClose,
  onImported,
}: {
  filePath: string;
  preview: EmployeeBundleImportPreview;
  onClose: () => void;
  onImported: (createdGroupSessionId?: string) => void;
}) {
  const { t } = useTranslation();
  const showToast = useAppStore((s) => s.showToast);
  const refreshEmployees = useEmployeesStore((s) => s.refreshEmployees);
  const [approvedElevated, setApprovedElevated] = useState<Set<string>>(new Set());
  const [conflictStrategy, setConflictStrategy] = useState<"rename" | "overwrite">("rename");
  const [createGroup, setCreateGroup] = useState(Boolean(preview.manifest.team));
  const [importing, setImporting] = useState(false);

  const toggleElevated = (id: string) => {
    setApprovedElevated((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleConfirm = async () => {
    setImporting(true);
    try {
      const result = await employeesApi.confirmImportEmployeeBundle({
        filePath,
        approvedElevatedIds: Array.from(approvedElevated),
        conflictStrategy,
        createGroup: Boolean(preview.manifest.team) && createGroup,
      });
      await refreshEmployees();
      if (result.createdGroupSessionId) {
        await useAppStore.getState().refreshSessions();
        await useAppStore.getState().selectSession(result.createdGroupSessionId);
      }
      showToast(
        t("employees.import.successToast", { count: result.imported.length }),
        { variant: "info" },
      );
      onImported(result.createdGroupSessionId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setImporting(false);
    }
  };

  const totalKnowledgeFiles = preview.manifest.employees.reduce(
    (sum, e) => sum + (e.knowledgeFiles?.length ?? 0),
    0,
  );

  return (
    <div
      className="emp-overlay emp-overlay--center"
      role="dialog"
      aria-modal="true"
      aria-label={t("employees.import.title")}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="emp-modal">
        <div className="emp-drawer-header">
          <div>
            <h2 className="employee-card-name">{t("employees.import.title")}</h2>
            <span className="emp-hint">
              {t("employees.import.subtitle", {
                employees: preview.manifest.employees.length,
                files: totalKnowledgeFiles,
              })}
            </span>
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

        <div className="emp-drawer-body">
          {preview.elevatedPermissionIds.length > 0 ? (
            <div className="emp-warning-box">
              <div className="employee-card-name-row">
                <ShieldAlert size={15} />
                <strong>{t("employees.import.elevatedWarningTitle")}</strong>
              </div>
              <span>{t("employees.import.elevatedWarningDesc")}</span>
            </div>
          ) : null}

          <div className="emp-knowledge-list">
            {preview.manifest.employees.map((emp) => {
              const isElevated = preview.elevatedPermissionIds.includes(emp.id);
              const isExisting = preview.existingIds.includes(emp.id);
              return (
                <div key={emp.id} className="emp-knowledge-row">
                  <div className="emp-drawer-preview">
                    <EmployeeAvatar
                      tone={emp.avatarTone}
                      glyph={emp.avatarGlyph}
                      size="sm"
                    />
                    <div className="emp-knowledge-info">
                      <div className="employee-card-name-row">
                        <span className="emp-knowledge-label">{emp.displayName}</span>
                        <span className={cx("emp-role-pill", `emp-tone-${emp.avatarTone}`)}>
                          {emp.role}
                        </span>
                        {isExisting ? (
                          <span className="emp-meta-chip">
                            {t("employees.import.alreadyExists")}
                          </span>
                        ) : null}
                      </div>
                      <span className="emp-hint">
                        {emp.modelHint ? `${emp.modelHint} · ` : ""}
                        {emp.knowledgeFiles?.length
                          ? t("employees.import.knowledgeCount", {
                              count: emp.knowledgeFiles.length,
                            })
                          : t("employees.import.noBundledFiles")}
                      </span>
                    </div>
                  </div>
                  {isElevated ? (
                    <label className="emp-hint">
                      <input
                        type="checkbox"
                        checked={approvedElevated.has(emp.id)}
                        onChange={() => toggleElevated(emp.id)}
                      />{" "}
                      {t("employees.import.allowElevated", {
                        preset: t(`employees.permissions.${emp.permissionPreset}`),
                      })}
                    </label>
                  ) : (
                    <span className="emp-meta-chip">
                      {t(`employees.permissions.${emp.permissionPreset}`)}
                    </span>
                  )}
                </div>
              );
            })}
          </div>

          {totalKnowledgeFiles > 0 ? (
            <div className="emp-hint">
              <FileText size={13} />{" "}
              {t("employees.import.knowledgeExtractHint", {
                count: totalKnowledgeFiles,
                kb: Math.max(1, Math.round(preview.totalKnowledgeBytes / 1024)),
              })}
            </div>
          ) : null}

          {preview.existingIds.length > 0 ? (
            <div className="emp-field">
              <label className="emp-label">{t("employees.import.conflictStrategy")}</label>
              <select
                className="emp-select"
                value={conflictStrategy}
                onChange={(e) =>
                  setConflictStrategy(e.target.value as "rename" | "overwrite")
                }
              >
                <option value="rename">{t("employees.import.conflictRename")}</option>
                <option value="overwrite">{t("employees.import.conflictOverwrite")}</option>
              </select>
            </div>
          ) : null}

          {preview.manifest.team ? (
            <label className="emp-label">
              <input
                type="checkbox"
                checked={createGroup}
                onChange={(e) => setCreateGroup(e.target.checked)}
              />{" "}
              {t("employees.import.createGroupCheck", {
                name: preview.manifest.team.name,
              })}
            </label>
          ) : null}

          {preview.warnings.length > 0 ? (
            <div className="emp-warning-box">
              <div className="employee-card-name-row">
                <AlertTriangle size={14} />
                <strong>{t("employees.import.warnings")}</strong>
              </div>
              {preview.warnings.map((w, idx) => (
                <span key={idx}>{w}</span>
              ))}
            </div>
          ) : null}
        </div>

        <div className="emp-drawer-footer">
          <button type="button" className="emp-btn" onClick={onClose} disabled={importing}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="emp-btn emp-btn--primary"
            disabled={importing}
            onClick={() => void handleConfirm()}
          >
            {importing ? t("employees.import.importing") : t("employees.import.confirm")}
          </button>
        </div>
      </div>
    </div>
  );
}
