import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Folder, FolderPlus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/ui";
import { normalizeProjectPath } from "../../lib/sidebar-session-groups";
import { useAppStore } from "../../stores/app-store";
import { canvasProjects, openDrama } from "./useOpenDrama";
import "./canvas-picker.css";

export function useCanvasPicker() {
  const [open, setOpen] = useState(false);
  return { show: () => setOpen(true), dialog: open && createPortal(<Picker close={() => setOpen(false)} />, document.body) };
}

function Picker({ close }: { close: () => void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const workspace = useAppStore(s => s.workspace);
  const openProjects = useAppStore(s => s.openProjects);
  const meta = useAppStore(s => s.projectMeta);
  const projects = canvasProjects({ workspace, openProjects });
  const [selected, select] = useState(projects[0]?.path);
  const [busy, setBusy] = useState(false);
  const valid = projects.some(row => row.path === selected);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  async function confirm() {
    if (!selected || !valid || busy) return;
    setBusy(true);
    try { await openDrama(selected, t("drama.creation")); }
    catch (error) { useAppStore.getState().showToast(error instanceof Error ? error.message : t("drama.unavailable"), { variant: "error" }); }
    finally { close(); }
  }
  return <dialog className="canvas-picker no-drag" ref={ref} aria-labelledby="canvas-project-title"
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={e => { e.preventDefault(); void confirm(); }}>
      <h2 id="canvas-project-title">{t("drama.selectProject")}</h2>
      <p>{t("drama.projectHint")}</p>
      <div className="canvas-project-list">
        {projects.map(({ path, name }) => <Button key={path} type="button" variant="ghost" aria-pressed={selected === path}
          disabled={busy} title={path} onClick={() => select(path)}>
          <Folder size={18} aria-hidden /><span>{meta[normalizeProjectPath(path) || path]?.name || name}<small>{path}</small></span>
          {selected === path && <Check size={16} aria-hidden />}
        </Button>)}
      </div>
      <footer>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => { close(); void useAppStore.getState().openProject(); }}>
          <FolderPlus size={15} aria-hidden />{t("drama.addProject")}
        </Button>
        <Button className="canvas-cancel" type="button" disabled={busy} onClick={close}>{t("common.cancel")}</Button>
        <Button type="submit" variant="primary" disabled={busy || !valid}>{t("drama.enter")}</Button>
      </footer>
    </form>
  </dialog>;
}
