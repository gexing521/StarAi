import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  GROUP_COLLABORATION_MODES,
  MAX_GROUP_MEMBERS,
  MIN_GROUP_MEMBERS,
  defaultEmployeeAvatarGlyph,
  defaultEmployeeAvatarTone,
  type GroupCollaborationMode,
  type SessionSummary,
} from "@pi-desktop/shared";
import { useTranslation } from "react-i18next";
import { EmployeeAvatar } from "../../../components/employees/EmployeeAvatar";
import { Button, Checkbox, Field, Input, Select } from "../../../components/ui";
import { useAppStore } from "../../../stores/app-store";
import { useEmployeesStore } from "../../../stores/employees-store";

export function UpgradeToGroupDialog({
  session,
  open,
  onClose,
}: {
  session: SessionSummary;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const employees = useEmployeesStore((s) => s.employees);
  const loaded = useEmployeesStore((s) => s.loaded);
  const upgradeSessionToGroup = useEmployeesStore((s) => s.upgradeSessionToGroup);
  const showToast = useAppStore((s) => s.showToast);

  const lockedEmployeeId = session.sessionKind === "employee" ? session.employeeId : undefined;
  const [selected, setSelected] = useState<string[]>(() => (lockedEmployeeId ? [lockedEmployeeId] : []));
  const [title, setTitle] = useState(session.title || "");
  const [mode, setMode] = useState<GroupCollaborationMode>("handoff");
  const [submitting, setSubmitting] = useState(false);
  const running = useAppStore((s) => Boolean(s.runningSessions[session.id]));

  useEffect(() => {
    if (!open) return;
    if (!loaded) void useEmployeesStore.getState().ensureLoaded();
    setSelected(lockedEmployeeId ? [lockedEmployeeId] : []);
    setTitle(session.title || "");
    setMode("handoff");
  }, [open, loaded, lockedEmployeeId, session.id, session.title]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  if (!open) return null;

  const enabledEmployees = employees.filter((e) => e.enabled !== false);
  const toggleMember = (id: string) => {
    if (id === lockedEmployeeId) return;
    setSelected((prev) =>
      prev.includes(id)
        ? prev.filter((item) => item !== id)
        : prev.length < MAX_GROUP_MEMBERS ? [...prev, id] : prev,
    );
  };

  const canSubmit = selected.length >= MIN_GROUP_MEMBERS && !submitting && !running;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      await upgradeSessionToGroup(
        session.id,
        {
          memberIds: selected,
          leaderId: lockedEmployeeId ?? selected[0],
          mode,
          maxRounds: 4,
          continuousHandoff: mode === "handoff",
        },
        title.trim() || undefined,
      );
      showToast(t("groupChat.upgrade.successToast"), { variant: "info" });
      onClose();
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), { variant: "error" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="group-create-dialog"
      aria-label={t("groupChat.upgrade.title")}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <form onSubmit={(e) => void handleSubmit(e)}>
        <header>
          <h2>{t("groupChat.upgrade.title")}</h2>
          <p className="emp-hint">{t("groupChat.upgrade.hint")}</p>
        </header>
        <div className="group-create-body">
          <div className="group-create-fields">
            <Field label={t("groupChat.upgrade.groupName")}>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t("groupChat.upgrade.groupNamePlaceholder")}
              />
            </Field>
            <Field label={t("groupChat.upgrade.mode")}>
              <Select
                aria-label={t("groupChat.upgrade.mode")}
                value={mode}
                onChange={(e) => setMode(e.target.value as GroupCollaborationMode)}
              >
                {GROUP_COLLABORATION_MODES.map((m) => (
                  <option key={m} value={m}>{t(`groupChat.modes.${m}`)}</option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="group-create-roster" role="group" aria-label={t("groupChat.inspector.members")}>
            {enabledEmployees.map((emp) => {
              const checked = selected.includes(emp.id);
              const locked = emp.id === lockedEmployeeId;
              const tone = emp.avatarTone ?? defaultEmployeeAvatarTone(emp.id);
              const glyph = emp.avatarGlyph ?? defaultEmployeeAvatarGlyph(emp.displayName, emp.id);
              return (
                <Checkbox
                  key={emp.id}
                  checked={checked}
                  disabled={locked}
                  onChange={() => toggleMember(emp.id)}
                  label={
                    <span className="group-create-member" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <EmployeeAvatar tone={tone} glyph={glyph} image={emp.avatarImage} size="xs" />
                      <span>{emp.displayName}</span>
                      {emp.role ? <small>{emp.role}</small> : null}
                      {locked ? <strong>{t("groupChat.upgrade.currentEmployee")}</strong> : null}
                    </span>
                  }
                />
              );
            })}
          </div>
        </div>
        <footer>
          <span>
            {t("groupChat.upgrade.selectedCount", {
              count: selected.length,
              min: MIN_GROUP_MEMBERS,
            })}
          </span>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={!canSubmit} data-testid="confirm-upgrade-to-group">
            {submitting ? t("groupChat.upgrade.upgrading") : t("groupChat.upgrade.confirm")}
          </Button>
        </footer>
      </form>
    </dialog>
  );
}
