import { useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  GROUP_COLLABORATION_MODES, MAX_GROUP_MEMBERS, MAX_SESSION_TITLE_LENGTH, MIN_GROUP_MEMBERS,
  EMPLOYEE_STARTER_PRESETS, isGroupCollaborationMode, type GroupCollaborationMode, type StarterEmployeeTeam,
} from "@pi-desktop/shared";
import { EmployeeAvatar } from "../../../components/employees/EmployeeAvatar";
import { Button, Checkbox, Field, Input, SegmentedControl, Select } from "../../../components/ui";
import { useBlockingOverlay } from "../../../lib/blocking-overlay";
import { portalToBody } from "../../../lib/portal-visibility";
import { useAppStore } from "../../../stores/app-store";
import { useEmployeesStore } from "../../../stores/employees-store";
import { GroupAvatarPicker } from "./GroupAvatarPicker";
import { StarterTeamGrid } from "./StarterTeamGrid";

export function GroupCreateDialog({ onClose, initialIds = [], initialTitle = "", initialMode = "discuss" }: {
  onClose: () => void;
  initialIds?: string[];
  initialTitle?: string;
  initialMode?: GroupCollaborationMode;
}) {
  const { t } = useTranslation();
  useBlockingOverlay();
  const dialog = useRef<HTMLDialogElement>(null);
  const employees = useEmployeesStore((s) => s.employees);
  const loaded = useEmployeesStore((s) => s.loaded);
  const loading = useEmployeesStore((s) => s.loading);
  const [view, setView] = useState<"templates" | "manual">(initialIds.length ? "manual" : "templates");
  const [ids, setIds] = useState(initialIds);
  const [query, setQuery] = useState("");
  const [title, setTitle] = useState(initialTitle);
  const [image, setImage] = useState<string>();
  const [mode, setMode] = useState(initialMode);
  const [busy, setBusy] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const store = useEmployeesStore.getState();
    if (!store.loaded && !store.loading) void store.ensureLoaded();
    return () => el.close();
  }, []);

  const selected = ids.filter((id) => employees.some((e) => e.id === id));
  const fallback = selected.slice(0, 3).map((id) => employees.find((e) => e.id === id)?.displayName).join(" · ");
  const groupTitle = (title.trim() || fallback).slice(0, MAX_SESSION_TITLE_LENGTH);
  const filter = query.trim().toLowerCase();
  const matches = employees.filter((e) => `${e.displayName} ${e.role ?? ""} ${e.id}`.toLowerCase().includes(filter));
  const valid = loaded && !avatarBusy && selected.length >= MIN_GROUP_MEMBERS && selected.length <= MAX_GROUP_MEMBERS;

  const canInstall = view === "templates" && loaded &&
    EMPLOYEE_STARTER_PRESETS.some((p) => !employees.some((e) => e.id === p.id));

  async function submit(action: "manual" | "install" | StarterEmployeeTeam) {
    if (submitting.current || avatarBusy || (action === "manual" && !valid)) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    const store = useEmployeesStore.getState();
    try {
      if (action === "install") {
        await store.ensureStarterEmployees(EMPLOYEE_STARTER_PRESETS.map((p) => p.id));
        useAppStore.getState().showToast(t("employees.toast.startersInstalled"), { variant: "info" });
        return;
      }
      const id = action === "manual"
        ? await store.createGroupChat({ title: groupTitle, avatarImage: image, memberIds: selected, leaderId: selected[0], mode })
        : await store.createStarterTeamGroup(action);
      if (id) onClose();
      else setError(t("groupChat.create.failed"));
    } catch (err) {
      setError(t("groupChat.create.failed"));
      if (action !== "manual") {
        useAppStore.getState().showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return portalToBody(
    <dialog ref={dialog} className="group-create-dialog no-drag" data-view={view} aria-labelledby="group-create-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
      <form onSubmit={(event) => { event.preventDefault(); if (view === "manual") void submit("manual"); }}>
        <header>
          <h2 id="group-create-title">{t("groupChat.create.title")}</h2>
          <SegmentedControl<"templates" | "manual"> label={t("groupChat.create.title")} role="group"
            value={view} disabled={busy || avatarBusy} onChange={(next) => { setView(next); setError(""); }}
            options={[
              { value: "templates", label: t("employees.starterTeams.title") },
              { value: "manual", label: t("groupChat.create.manual") },
            ]} />
        </header>
        {view === "templates" ? (
          <div className="group-create-body" key="templates">
            <StarterTeamGrid disabled={busy || loading} onStart={(team) => void submit(team)} />
          </div>
        ) : (
        <div className="group-create-body" key="manual">
          <p className="emp-hint">{t("groupChat.create.guide", { min: MIN_GROUP_MEMBERS, max: MAX_GROUP_MEMBERS })}</p>
          <GroupAvatarPicker title={groupTitle || t("groupChat.create.title")} generationTitle={title}
            image={image} onChange={setImage} disabled={busy} onBusyChange={setAvatarBusy} />
          <div className="group-create-fields">
            <Field label={t("groupChat.create.name")}>
              <Input value={title} disabled={busy} maxLength={MAX_SESSION_TITLE_LENGTH}
                placeholder={fallback || t("groupChat.create.optional")} onChange={(e) => setTitle(e.target.value)} />
            </Field>
            <Field label={t("groupChat.modeLabel")}>
              <Select value={mode} disabled={busy} onChange={(e) => {
                if (isGroupCollaborationMode(e.target.value)) setMode(e.target.value);
              }}>
                {GROUP_COLLABORATION_MODES.map((m) => <option key={m} value={m}>{t(`groupChat.modes.${m}`)}</option>)}
              </Select>
            </Field>
          </div>
          <p className="emp-hint">{t(`groupChat.modeHints.${mode}`)}</p>
          {!loaded ? (loading ? <p role="status">{t("groupChat.create.loading")}</p> : (
            <div role="alert">{t("groupChat.create.loadFailed")}
              <Button type="button" onClick={() => void useEmployeesStore.getState().refreshEmployees()}>{t("groupChat.create.retry")}</Button>
            </div>
          )) : employees.length < MIN_GROUP_MEMBERS ? (
            <>
              <p>{t("groupChat.create.missing")}</p>
              <Button type="button" onClick={() => { onClose(); useAppStore.getState().setPage("employees"); }}>
                {t("groupChat.create.manage")}
              </Button>
            </>
          ) : (
            <>
              <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)}
                aria-label={t("groupChat.inspector.searchMemberPlaceholder")} placeholder={t("groupChat.inspector.searchMemberPlaceholder")} />
              <div className="group-create-roster" role="group" aria-label={t("groupChat.inspector.members")}>
                {!matches.length && <p className="emp-hint">{t("groupChat.inspector.noMatchingEmployees")}</p>}
                {matches.map((emp) => (
                  <Checkbox key={emp.id} checked={selected.includes(emp.id)}
                    disabled={busy || (selected.length >= MAX_GROUP_MEMBERS && !selected.includes(emp.id))}
                    onChange={() => setIds(selected.includes(emp.id) ? selected.filter((id) => id !== emp.id) : [...selected, emp.id])}
                    label={<span className="group-create-member">
                      <EmployeeAvatar tone={emp.avatarTone} glyph={emp.avatarGlyph} image={emp.avatarImage} size="sm" />
                      <span>{emp.displayName}</span><small>{emp.role}</small>
                      {selected[0] === emp.id && <strong>{t("groupChat.inspector.leader")}</strong>}
                    </span>} />
                ))}
              </div>
            </>
          )}
        </div>
        )}
        <footer>
          {error && <span role="alert">{error}</span>}
          {canInstall && (
            <Button type="button" className="group-install-starters" disabled={busy || loading} onClick={() => void submit("install")}>
              <Sparkles size={13} />{t("employees.starterTeams.installAll")}
            </Button>
          )}
          {view === "manual" && <span role="status">{t("groupChat.create.selected", { count: selected.length })}</span>}
          <Button type="button" disabled={busy} onClick={onClose}>{t("common.cancel")}</Button>
          {view === "manual" && (
            <Button type="submit" variant="primary" disabled={!valid || busy}>{t("groupChat.create.submit")}</Button>
          )}
        </footer>
      </form>
    </dialog>,
  );
}
