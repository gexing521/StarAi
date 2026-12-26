import { useMemo } from "react";
import { FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, Field, Select } from "../../../components/ui";
import { listSwitcherProjects, normalizeProjectPath, projectIsArchived } from "../../../lib/sidebar-preferences";
import { useAppStore } from "../../../stores/app-store";

// Remote project keys and mounted remote workspaces are not local group roots.
export function localGroupProject(path?: string) {
  const key = normalizeProjectPath(path);
  if (!path || !key || !/^(?:\/|[a-z]:\/)/i.test(key)) return null;
  const { openProjects, workspace, projectMeta } = useAppStore.getState();
  if (projectIsArchived(path, projectMeta) || (workspace?.remote && normalizeProjectPath(workspace.path) === key) ||
      openProjects.some(p => p.remote && normalizeProjectPath(p.path) === key)) return null;
  return path;
}

export function GroupProjectPicker({ value, folders, disabled, onChange, onBrowse }: {
  value: string | null;
  folders: string[];
  disabled: boolean;
  onChange: (path: string | null) => void;
  onBrowse: () => void;
}) {
  const { t } = useTranslation();
  const openProjectPaths = useAppStore(s => s.openProjectPaths);
  const openProjects = useAppStore(s => s.openProjects);
  const workspace = useAppStore(s => s.workspace);
  const projectMeta = useAppStore(s => s.projectMeta);
  const projectSort = useAppStore(s => s.projectSort);
  const projects = useMemo(() => listSwitcherProjects({
    openProjectPaths: [...openProjectPaths, ...folders], openProjects, workspace, projectMeta, projectSort,
  }).filter(p => localGroupProject(p.path)), [openProjectPaths, folders, openProjects, workspace, projectMeta, projectSort]);
  const selected = projects.find(p => p.key === normalizeProjectPath(value));
  return (
    <div className="group-create-project">
      <Field label={t("project.title")}>
        <Select value={selected?.path ?? value ?? ""} disabled={disabled} title={value ?? t("project.noProjectHint")}
          onChange={event => onChange(event.target.value || null)}>
          <option value="">{t("project.noProject")}</option>
          {value && !selected && <option value={value}>{value}</option>}
          {projects.map(p => <option key={p.key} value={p.path}>{p.name} · {p.path}</option>)}
        </Select>
      </Field>
      <Button type="button" disabled={disabled} onClick={onBrowse}>
        <FolderOpen size={15} aria-hidden />{t("project.createChooseLocation")}
      </Button>
    </div>
  );
}
