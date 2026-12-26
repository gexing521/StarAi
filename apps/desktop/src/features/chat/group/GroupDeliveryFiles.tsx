import { useEffect, useState } from "react";
import { Download, FileText } from "lucide-react";
import { useTranslation } from "react-i18next";
import { approvedGoalOutputs, type GroupRunState } from "@pi-desktop/shared";
import { Button, TooltipButton } from "../../../components/ui";
import { useDownloadChatFileRef, useOpenChatFileRef } from "../../../hooks/use-preview-target";
import { api } from "../../../lib/api";
import { employeesApi } from "../../../lib/employees-api";
import { useAppStore } from "../../../stores/app-store";

/** A declared output must still resolve exactly in its own session. Never
 * substitute a same-named attachment, a fuzzy match or another project root. */
export function useGroupFileActions(sessionId: string) {
  const { t } = useTranslation();
  const preview = useOpenChatFileRef();
  const download = useDownloadChatFileRef();
  return async (path: string, action: "preview" | "download") => {
    const state = useAppStore.getState();
    const session = state.sessions.find(item => item.id === sessionId);
    if (!session || sessionId !== state.activeSessionId || session.remoteWorkspace || state.workspace?.remote) return;
    const ref = path.replaceAll("\\", "/");
    const absolute = /^(?:\/|[a-z]:\/)/iu.test(ref);
    try {
      const { match } = await api.fsResolveRef(ref, sessionId);
      const current = useAppStore.getState();
      const owner = current.sessions.find(item => item.id === sessionId);
      if (!owner || current.activeSessionId !== sessionId || owner.projectPath !== session.projectPath ||
          owner.worktree?.branch !== session.worktree?.branch || current.workspace?.path !== state.workspace?.path) return;
      const exact = absolute ? match?.matchedBy === "exact-absolute"
        : match?.matchedBy === "exact-relative" && match.relativePath === ref;
      const scratch = match?.root === "scratch" && match.sessionScratch;
      const project = match?.root === "workspace" && match.projectRoot?.primary;
      if (!match || !exact || match.target === "directory" ||
          !(session.projectPath || session.worktree ? project || (absolute && scratch) : scratch)) {
        current.showToast(t("chat.fileRefMissing", { name: path }), { variant: "error" });
        return;
      }
      if (action === "preview") preview(match.absolutePath);
      else download(match.absolutePath);
    } catch {
      if (useAppStore.getState().activeSessionId === sessionId) {
        state.showToast(t("chat.fileRefLookupFailed"), { variant: "error" });
      }
    }
  };
}

export function GroupDeliveryFiles({ sessionId, run, temporary }: {
  sessionId: string;
  run?: GroupRunState;
  temporary: boolean;
}) {
  const { t } = useTranslation();
  const open = useGroupFileActions(sessionId);
  const [saved, setSaved] = useState<string[]>([]);
  // The startup snapshot covers active and resumable runs only. Read the
  // latest settled result for this open team without reviving a finished run.
  const restore = !run;
  useEffect(() => {
    if (!restore) return;
    let current = true;
    void employeesApi.groupActivity(sessionId).then(snapshot => {
      if (current && snapshot.sessionId === sessionId) setSaved(snapshot.approvedOutputs ?? []);
    }).catch(() => { /* Older hosts may have no ledger. */ });
    return () => { current = false; };
  }, [restore, sessionId]);
  const paths = run ? approvedGoalOutputs(run) : saved;
  if (!paths.length) return null;
  return (
    <div className="group-delivery" data-testid="group-delivery">
      <ul className="group-delivery-files" aria-label={t("groupChat.goal.outputs")}>
        {paths.map(path => (
          <li key={path}>
            <Button type="button" size="sm" variant="ghost" title={path} aria-label={`${t("chat.previewFile")} ${path}`}
              onClick={() => void open(path, "preview")}>
              <FileText size={14} aria-hidden /><span dir="auto">{path}</span>
            </Button>
            <TooltipButton type="button" className="group-file-download" tooltip={t("chat.downloadFile")}
              ariaLabel={`${t("chat.downloadFile")} ${path}`} onClick={() => void open(path, "download")}>
              <Download size={14} aria-hidden />
            </TooltipButton>
          </li>
        ))}
      </ul>
      {temporary && <span className="emp-hint">{t("groupChat.goal.temporaryFiles")}</span>}
    </div>
  );
}
