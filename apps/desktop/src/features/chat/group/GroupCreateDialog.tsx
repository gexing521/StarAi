import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  GROUP_COLLABORATION_MODES, MAX_GROUP_MEMBERS, MAX_SESSION_TITLE_LENGTH, MIN_GROUP_MEMBERS,
  isGroupCollaborationMode, type GroupCollaborationMode,
} from "@pi-desktop/shared";
import { EmployeeAvatar } from "../../../components/employees/EmployeeAvatar";
import { Button, Checkbox, Field, Input, Select } from "../../../components/ui";
import { useBlockingOverlay } from "../../../lib/blocking-overlay";
import { portalToBody } from "../../../lib/portal-visibility";
import { useAppStore } from "../../../stores/app-store";
import { useEmployeesStore } from "../../../stores/employees-store";
import { GroupAvatarPicker } from "./GroupAvatarPicker";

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
  const [ids, setIds] = useState(initialIds);
  const [query, setQuery] = useState("");
  const [title, setTitle] = useState(initialTitle);
  const [image, setImage] = useState<string>();
  const [mode, setMode] = useState(initialMode);
  const [busy, setBusy] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [failed, setFailed] = useState(false);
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

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const id = await useEmployeesStore.getState().createGroupChat({
        title: groupTitle, avatarImage: image, memberIds: selected, leaderId: selected[0], mode,
      });
      if (id) onClose();
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return portalToBody(
    <dialog ref={dialog} className="group-create-dialog no-drag" aria-labelledby="group-create-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
      <form onSubmit={(event) => void submit(event)}>
        <header>
          <h2 id="group-create-title">{t("groupChat.create.title")}</h2>
          <p className="emp-hint">{t("groupChat.create.guide", { min: MIN_GROUP_MEMBERS, max: MAX_GROUP_MEMBERS })}</p>
        </header>
        <div className="group-create-body">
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
          {failed && <p role="alert">{t("groupChat.create.failed")}</p>}
        </div>
        <footer>
          <span role="status">{t("groupChat.create.selected", { count: selected.length })}</span>
          <Button type="button" disabled={busy} onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!valid || busy}>{t("groupChat.create.submit")}</Button>
        </footer>
      </form>
    </dialog>,
  );
}
