import { useEffect, useRef, useState } from "react";
import { Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  GROUP_COLLABORATION_MODES, MAX_GROUP_MEMBERS, MAX_SESSION_TITLE_LENGTH, MIN_GROUP_MEMBERS,
  EMPLOYEE_STARTER_PRESETS, isRetiredStarter, isGroupCollaborationMode, type GroupCollaborationMode, type StarterEmployeeTeam,
} from "@pi-desktop/shared";
import { EmployeeAvatar } from "../../../components/employees/EmployeeAvatar";
import { Button, Checkbox, Field, Input, SegmentedControl, Select } from "../../../components/ui";
import { api } from "../../../lib/api";
import { useBlockingOverlay } from "../../../lib/blocking-overlay";
import { portalToBody } from "../../../lib/portal-visibility";
import { useAppStore } from "../../../stores/app-store";
import { useEmployeesStore } from "../../../stores/employees-store";
import { GroupAvatarPicker } from "./GroupAvatarPicker";
import { GroupGoalActions, GroupGoalPanel } from "./GroupGoalPanel";
import { GroupProjectPicker, localGroupProject } from "./GroupProjectPicker";
import { useGroupGoal } from "./useGroupGoal";
import { StarterTeamGrid } from "./StarterTeamGrid";

type CreateView = "goal" | "templates" | "manual";

export function GroupCreateDialog({ onClose, initialIds = [], initialTitle = "", initialMode = "discuss" }: {
  onClose: () => void;
  initialIds?: string[];
  initialTitle?: string;
  initialMode?: GroupCollaborationMode;
}) {
  const { t } = useTranslation();
  useBlockingOverlay();
  const dialog = useRef<HTMLDialogElement>(null);
  const roster = useEmployeesStore((s) => s.employees);
  const employees = roster.filter(e => !isRetiredStarter(e) || initialIds.includes(e.id));
  const loaded = useEmployeesStore((s) => s.loaded);
  const loading = useEmployeesStore((s) => s.loading);
  const [view, setView] = useState<CreateView>(initialIds.length ? "manual" : "goal");
  const [projectPath, setProjectPath] = useState(() => localGroupProject(useAppStore.getState().activeProjectPath));
  const [folders, setFolders] = useState<string[]>([]);
  const goal = useGroupGoal(onClose, projectPath);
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
    el.querySelector("textarea")?.focus();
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

  const canInstall = loaded &&
    EMPLOYEE_STARTER_PRESETS.some((p) => !employees.some((e) => e.id === p.id));
  const launching = goal.phase === "launching";
  function dismiss() {
    if (submitting.current || launching) return;
    goal.cancelPlanning();
    onClose();
  }

  function manage() {
    dismiss();
    useAppStore.getState().setPage("employees");
  }

  function selectProject(next: string | null) {
    if (goal.locked || next === projectPath) return;
    goal.resetPlan();
    setError("");
    setProjectPath(next);
  }

  async function browse() {
    if (submitting.current || goal.locked || avatarBusy) return;
    submitting.current = true;
    goal.cancelPlanning();
    setBusy(true);
    setError("");
    try {
      const picked = await api.pickProjectFolders();
      if (picked.canceled || !picked.folders.length) return;
      const paths = picked.folders.filter(path => localGroupProject(path));
      if (!paths.length) return setError(t("groupChat.goal.folderFailed"));
      setFolders(current => [...new Set([...current, ...paths])]);
      selectProject(paths[0]);
    } catch {
      setError(t("groupChat.goal.folderFailed"));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function submit(action: "manual" | "install" | StarterEmployeeTeam) {
    if (submitting.current || avatarBusy || (action === "manual" && !valid)) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    const store = useEmployeesStore.getState();
    try {
      if (action === "install") {
        await store.ensureStarterEmployees(EMPLOYEE_STARTER_PRESETS.map((p) => p.id));
        if (view === "goal") goal.resetPlan();
        useAppStore.getState().showToast(t("groupChat.goal.installed"), { variant: "info" });
        return;
      }
      const id = action === "manual"
        ? await store.createGroupChat({ title: groupTitle, projectPath, avatarImage: image, memberIds: selected, leaderId: selected[0], mode })
        : await store.createStarterTeamGroup(action, projectPath);
      if (id) onClose();
      else setError(t("groupChat.create.failed"));
    } catch (err) {
      if (view === "goal") {
        setError(t("groupChat.goal.installFailed"));
        return;
      }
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
      onCancel={(event) => { event.preventDefault(); dismiss(); }}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (view === "manual") void submit("manual");
        if (view === "goal" && !submitting.current) void goal.run("launch");
      }}>
        <header>
          <h2 id="group-create-title">{t("groupChat.create.title")}</h2>
          <SegmentedControl<CreateView> label={t("groupChat.create.title")} role="group"
            value={view} disabled={busy || avatarBusy || goal.locked} onChange={(next) => {
              if (view === next) return;
              goal.cancelPlanning();
              setView(next);
              setError("");
            }}
            options={[
              { value: "goal", label: t("groupChat.goal.tab") },
              { value: "templates", label: t("groupChat.goal.templates") },
              { value: "manual", label: t("groupChat.goal.manual") },
            ]} />
          <GroupProjectPicker value={projectPath} folders={folders} disabled={busy || avatarBusy || goal.locked}
            onChange={selectProject} onBrowse={() => void browse()} />
        </header>
        {view === "goal" ? (
          <GroupGoalPanel goal={goal} busy={busy} onManage={manage}
            onInstall={canInstall ? () => void submit("install") : undefined} />
        ) : view === "templates" ? (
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
              <Button type="button" onClick={manage}>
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
          {view === "goal" && goal.issue && (goal.issue !== "missing" || goal.retrySend) && (
            <span role="alert">{t(`groupChat.goal.${goal.issue}`)}</span>
          )}
          {view === "goal" && goal.phase !== "idle" && <span role="status">{t(`groupChat.goal.${goal.phase}`)}</span>}
          {view === "templates" && canInstall && (
            <Button type="button" className="group-install-starters" disabled={busy || loading} onClick={() => void submit("install")}>
              <Sparkles size={13} />{t("employees.starterTeams.installAll")}
            </Button>
          )}
          {view === "manual" && <span role="status">{t("groupChat.create.selected", { count: selected.length })}</span>}
          <Button type="button" className="group-create-cancel" disabled={busy || launching} onClick={dismiss}>
            {goal.retrySend ? t("common.close") : t("common.cancel")}
          </Button>
          {view === "goal" && <GroupGoalActions goal={goal} busy={busy} />}
          {view === "manual" && (
            <Button type="submit" variant="primary" disabled={!valid || busy}>{t("groupChat.create.submit")}</Button>
          )}
        </footer>
      </form>
    </dialog>,
  );
}
