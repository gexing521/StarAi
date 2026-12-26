import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  EmployeeProfile,
  GroupActivityEntry,
  GroupActivitySnapshot,
  GroupArtifactEntry,
} from "@pi-desktop/shared";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, Select, TooltipButton } from "../../../components/ui";
import { useOpenPreviewTarget } from "../../../hooks/use-preview-target";
import { employeesApi } from "../../../lib/employees-api";
import { useEmployeesStore } from "../../../stores/employees-store";
import { useGroupFileActions } from "./GroupDeliveryFiles";

function basename(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/").replace(/\/+$/, "");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function ArtifactIcon({ kind }: { kind: GroupArtifactEntry["kind"] }) {
  if (kind === "image") return <FileImage size={14} />;
  if (kind === "video") return <FileVideo size={14} />;
  if (kind === "audio") return <FileAudio size={14} />;
  return <FileText size={14} />;
}

function ActivityStatusIcon({ status }: { status: GroupActivityEntry["status"] }) {
  if (status === "ok") return <CheckCircle2 size={13} className="group-act-status is-ok" />;
  if (status === "denied") return <ShieldAlert size={13} className="group-act-status is-denied" />;
  return <AlertCircle size={13} className="group-act-status is-failed" />;
}

function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function GroupArtifactsActivityPanel({
  sessionId,
  view,
  byId,
}: {
  sessionId: string;
  view: "artifacts" | "activity";
  byId: ReadonlyMap<string, EmployeeProfile>;
}) {
  const { t } = useTranslation();
  const runSeq = useEmployeesStore((s) => s.groupRunStates[sessionId]?.seq ?? 0);
  const runActive = useEmployeesStore((s) => Boolean(s.groupRunStates[sessionId]?.running));
  const openPreview = useOpenPreviewTarget();
  const openFile = useGroupFileActions(sessionId);
  const [snapshot, setSnapshot] = useState<GroupActivitySnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [employeeFilter, setEmployeeFilter] = useState("all");

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const data = await employeesApi.groupActivity(sessionId);
      setSnapshot(data);
    } catch {
      // Keep last known snapshot on transient read failure.
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void refresh();
  }, [refresh, runSeq, runActive]);

  const employeeOptions = useMemo(() => {
    const ids = new Set<string>();
    for (const item of snapshot?.activity ?? []) if (item.employeeId) ids.add(item.employeeId);
    for (const item of snapshot?.artifacts ?? []) if (item.employeeId) ids.add(item.employeeId);
    return [...ids].map((id) => ({
      id,
      name: byId.get(id)?.displayName ?? snapshot?.activity.find((a) => a.employeeId === id)?.employeeName ?? id,
    }));
  }, [byId, snapshot]);

  const artifacts = useMemo(() => {
    const list = snapshot?.artifacts ?? [];
    if (employeeFilter === "all") return list;
    return list.filter((item) => item.employeeId === employeeFilter);
  }, [snapshot, employeeFilter]);

  const activity = useMemo(() => {
    const list = snapshot?.activity ?? [];
    if (employeeFilter === "all") return list;
    return list.filter((item) => item.employeeId === employeeFilter);
  }, [snapshot, employeeFilter]);

  const displayName = (id: string, fallback: string) => byId.get(id)?.displayName ?? (fallback || id);

  return (
    <div className="group-inspector-panel" data-testid={`group-inspector-${view}`}>
      <div className="group-panel-toolbar">
        {employeeOptions.length > 1 ? (
          <Select
            aria-label={t("groupChat.activity.filterEmployee")}
            value={employeeFilter}
            onChange={(e) => setEmployeeFilter(e.target.value)}
          >
            <option value="all">{t("groupChat.activity.allEmployees")}</option>
            {employeeOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>{opt.name}</option>
            ))}
          </Select>
        ) : (
          <span className="emp-hint">
            {view === "artifacts"
              ? t("groupChat.artifacts.count", { count: artifacts.length })
              : t("groupChat.activity.count", { count: activity.length })}
          </span>
        )}
        <Button type="button" variant="ghost" size="sm" disabled={loading} onClick={() => void refresh()}>
          <RefreshCw size={12} />
          <span>{t("groupChat.activity.refresh")}</span>
        </Button>
      </div>

      {view === "artifacts" ? (
        artifacts.length === 0 ? (
          <div className="emp-knowledge-empty">{t("groupChat.artifacts.empty")}</div>
        ) : (
          <ul className="group-artifacts-list">
            {artifacts.map((item) => (
              <li key={item.path} className="group-artifact-row">
                <span className="group-artifact-icon" aria-hidden="true">
                  <ArtifactIcon kind={item.kind} />
                </span>
                <div className="group-artifact-meta">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="group-artifact-link"
                    title={item.path}
                    onClick={() => void openFile(item.path, "preview")}
                  >
                    <span>{basename(item.path)}</span>
                    <ExternalLink size={11} />
                  </Button>
                  <span className="emp-hint" title={item.path}>
                    {displayName(item.employeeId, item.employeeName)} · {item.toolName} · R{item.round}
                  </span>
                </div>
                <TooltipButton type="button" className="group-file-download" tooltip={t("chat.downloadFile")}
                  ariaLabel={`${t("chat.downloadFile")} ${item.path}`} onClick={() => void openFile(item.path, "download")}>
                  <Download size={14} aria-hidden />
                </TooltipButton>
              </li>
            ))}
          </ul>
        )
      ) : activity.length === 0 ? (
        <div className="emp-knowledge-empty">{t("groupChat.activity.empty")}</div>
      ) : (
        <ul className="group-activity-list">
          {activity.map((entry) => (
            <li key={entry.id} className="group-activity-row">
              <div className="group-activity-head">
                <ActivityStatusIcon status={entry.status} />
                <strong className="group-activity-who">{displayName(entry.employeeId, entry.employeeName)}</strong>
                <span className="group-activity-tool">{entry.toolName}</span>
                {entry.durationMs !== undefined ? (
                  <span className="group-activity-dur">{formatDuration(entry.durationMs)}</span>
                ) : null}
              </div>
              {entry.summary ? (
                <div className="group-activity-summary" title={entry.summary}>{entry.summary}</div>
              ) : null}
              {entry.errorCode ? (
                <div className="group-activity-error">{entry.errorCode}</div>
              ) : null}
              {entry.paths && entry.paths.length > 0 ? (
                <div className="group-activity-paths">
                  {entry.paths.map((p) => (
                    <button
                      key={p}
                      type="button"
                      className="group-activity-path-chip"
                      title={p}
                      onClick={() => openPreview({ kind: "file", path: p })}
                    >
                      {basename(p)}
                    </button>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
