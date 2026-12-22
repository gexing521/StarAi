import { useCallback, useEffect, useState } from "react";
import type { ScheduledTask, ScheduledTaskCadence, SessionSummary } from "@pi-desktop/shared";
import { AlertTriangle, Clock, Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge, Button, Input, Select, SettingsToggle, Textarea } from "../../../components/ui";
import { api } from "../../../lib/api";
import { useAppStore } from "../../../stores/app-store";

const INTERVAL_OPTIONS = [15, 30, 60, 120, 240, 360, 720] as const;
const FAILURE_LIMIT_OPTIONS = [3, 5, 10] as const;

function buildSchedule(
  cadence: ScheduledTaskCadence,
  hour: number,
  minute: number,
  weekday: number,
  intervalMinutes: number,
): ScheduledTask["schedule"] {
  if (cadence === "manual") return null;
  if (cadence === "interval") return { hour: 0, minute: 0, weekday: 0, intervalMinutes };
  if (cadence === "hourly") return { hour: 0, minute: 0, weekday: 0 };
  if (cadence === "weekly") return { hour, minute, weekday, weekdays: [weekday] };
  return { hour, minute, weekday: 0 };
}

function formatCadence(
  task: ScheduledTask,
  t: (key: string, params?: Record<string, unknown>) => string,
): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const schedule = task.schedule;
  if (task.cadence === "manual") return t("groupChat.routines.cadences.manual");
  if (task.cadence === "hourly") return t("groupChat.routines.cadences.hourly");
  if (task.cadence === "interval") {
    return t("groupChat.routines.summaryInterval", { minutes: schedule?.intervalMinutes ?? 60 });
  }
  const time = `${pad(schedule?.hour ?? 9)}:${pad(schedule?.minute ?? 0)}`;
  if (task.cadence === "weekly") {
    const day = schedule?.weekdays?.[0] ?? schedule?.weekday ?? 0;
    return t("groupChat.routines.summaryWeekly", {
      day: t(`groupChat.routines.weekdays.${day}`),
      time,
    });
  }
  return t("groupChat.routines.summaryDaily", { time });
}

export function GroupRoutinesPanel({ session }: { session: SessionSummary }) {
  const { t } = useTranslation();
  const showToast = useAppStore((s) => s.showToast);
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [cadence, setCadence] = useState<ScheduledTaskCadence>("daily");
  const [hour, setHour] = useState(9);
  const [minute, setMinute] = useState(0);
  const [weekday, setWeekday] = useState(0);
  const [intervalMinutes, setIntervalMinutes] = useState<number>(60);
  const [maxConsecutiveFailures, setMaxConsecutiveFailures] = useState<number>(5);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listScheduled();
      setTasks(res.tasks.filter((task) => task.targetSessionId === session.id));
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setLoading(false);
    }
  }, [session.id, showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async () => {
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) return;
    setSaving(true);
    try {
      await api.createScheduled({
        title: title.trim() || trimmedPrompt.slice(0, 60),
        prompt: trimmedPrompt,
        cadence,
        enabled: true,
        schedule: buildSchedule(cadence, hour, minute, weekday, intervalMinutes),
        workspacePath: session.projectPath ?? undefined,
        targetSessionId: session.id,
        maxConsecutiveFailures,
      });
      setTitle("");
      setPrompt("");
      setCreating(false);
      showToast(t("groupChat.routines.createdToast"), { variant: "info" });
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (task: ScheduledTask) => {
    setBusyId(task.id);
    try {
      const { task: updated } = await api.updateScheduled({
        id: task.id,
        enabled: !task.enabled,
      });
      setTasks((prev) => prev.map((item) => (item.id === task.id ? updated : item)));
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNow = async (task: ScheduledTask) => {
    setBusyId(task.id);
    try {
      await api.executeScheduled(task.id);
      showToast(t("groupChat.routines.triggeredToast", { title: task.title }), { variant: "info" });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (task: ScheduledTask) => {
    setBusyId(task.id);
    try {
      await api.deleteScheduled(task.id);
      setTasks((prev) => prev.filter((item) => item.id !== task.id));
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="group-routines-panel" data-testid="group-routines-panel">
      <div className="group-artifacts-toolbar">
        <span className="emp-hint">{t("groupChat.routines.count", { count: tasks.length })}</span>
        <div className="group-routines-toolbar-actions">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void load()}
            disabled={loading}
            aria-label={t("groupChat.activity.refresh")}
          >
            <RefreshCw size={12} />
          </Button>
          <Button
            size="sm"
            variant={creating ? "ghost" : "primary"}
            onClick={() => setCreating((v) => !v)}
            data-testid="group-routine-new-btn"
          >
            <Plus size={12} />
            <span>{creating ? t("common.cancel") : t("groupChat.routines.addAction")}</span>
          </Button>
        </div>
      </div>

      <p className="emp-hint">{t("groupChat.routines.description")}</p>

      {creating && (
        <div className="group-routine-form" data-testid="group-routine-form">
          <label className="group-policy-field">
            <span className="emp-label">{t("groupChat.routines.titleLabel")}</span>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("groupChat.routines.titlePlaceholder")}
              maxLength={80}
            />
          </label>
          <label className="group-policy-field">
            <span className="emp-label">{t("groupChat.routines.promptLabel")}</span>
            <Textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={t("groupChat.routines.promptPlaceholder")}
            />
          </label>
          <label className="group-policy-field">
            <span className="emp-label">{t("groupChat.routines.cadenceLabel")}</span>
            <Select
              value={cadence}
              onChange={(e) => setCadence(e.target.value as ScheduledTaskCadence)}
            >
              <option value="daily">{t("groupChat.routines.cadences.daily")}</option>
              <option value="weekly">{t("groupChat.routines.cadences.weekly")}</option>
              <option value="hourly">{t("groupChat.routines.cadences.hourly")}</option>
              <option value="interval">{t("groupChat.routines.cadences.interval")}</option>
              <option value="manual">{t("groupChat.routines.cadences.manual")}</option>
            </Select>
          </label>

          {cadence === "interval" && (
            <label className="group-policy-field">
              <span className="emp-label">{t("groupChat.routines.intervalLabel")}</span>
              <Select
                value={intervalMinutes}
                onChange={(e) => setIntervalMinutes(Number(e.target.value))}
              >
                {INTERVAL_OPTIONS.map((mins) => (
                  <option key={mins} value={mins}>
                    {t("groupChat.routines.summaryInterval", { minutes: mins })}
                  </option>
                ))}
              </Select>
            </label>
          )}

          {(cadence === "daily" || cadence === "weekly") && (
            <div className="group-routine-time-row">
              {cadence === "weekly" && (
                <Select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
                  {[0, 1, 2, 3, 4, 5, 6].map((day) => (
                    <option key={day} value={day}>
                      {t(`groupChat.routines.weekdays.${day}`)}
                    </option>
                  ))}
                </Select>
              )}
              <Select value={hour} onChange={(e) => setHour(Number(e.target.value))}>
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>{String(h).padStart(2, "0")}</option>
                ))}
              </Select>
              <span>:</span>
              <Select value={minute} onChange={(e) => setMinute(Number(e.target.value))}>
                {[0, 15, 30, 45].map((m) => (
                  <option key={m} value={m}>{String(m).padStart(2, "0")}</option>
                ))}
              </Select>
            </div>
          )}

          <label className="group-policy-field">
            <span className="emp-label">{t("groupChat.routines.breakerLabel")}</span>
            <Select
              value={maxConsecutiveFailures}
              onChange={(e) => setMaxConsecutiveFailures(Number(e.target.value))}
            >
              {FAILURE_LIMIT_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {t("groupChat.routines.breakerOption", { count: n })}
                </option>
              ))}
            </Select>
          </label>

          <div className="group-routine-form-actions">
            <Button
              size="sm"
              variant="primary"
              disabled={!prompt.trim() || saving}
              onClick={() => void handleCreate()}
              data-testid="group-routine-save-btn"
            >
              {saving ? t("groupChat.routines.saving") : t("groupChat.routines.saveAction")}
            </Button>
          </div>
        </div>
      )}

      {tasks.length === 0 ? (
        <div className="group-member-picker-empty">
          {loading ? t("common.loading") : t("groupChat.routines.empty")}
        </div>
      ) : (
        <div className="group-routines-list">
          {tasks.map((task) => {
            const autoPaused = task.autoPausedReason === "consecutive_failures";
            const isBusy = busyId === task.id;
            return (
              <div key={task.id} className="group-routine-card" data-testid={`group-routine-${task.id}`}>
                <div className="group-routine-card-head">
                  <div className="group-routine-card-title-wrap">
                    <span className="group-routine-card-title">{task.title}</span>
                    <span className="emp-hint group-routine-cadence">
                      <Clock size={11} />
                      <span>{formatCadence(task, t)}</span>
                    </span>
                  </div>
                  <SettingsToggle
                    checked={task.enabled}
                    busy={isBusy}
                    label={task.title}
                    onChange={() => void handleToggle(task)}
                  />
                </div>
                <p className="group-routine-prompt">{task.prompt}</p>
                {autoPaused && (
                  <div className="group-routine-alert">
                    <Badge tone="warning">
                      <AlertTriangle size={11} />
                      <span>
                        {t("groupChat.routines.autoPausedBadge", {
                          count: task.consecutiveFailures ?? task.maxConsecutiveFailures ?? 5,
                        })}
                      </span>
                    </Badge>
                    <span className="emp-hint">{t("groupChat.routines.autoPausedHint")}</span>
                  </div>
                )}
                <div className="group-routine-card-footer">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={isBusy}
                    onClick={() => void handleRunNow(task)}
                  >
                    <Play size={11} />
                    <span>{t("groupChat.routines.runNow")}</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={isBusy}
                    onClick={() => void handleDelete(task)}
                    aria-label={t("groupChat.routines.deleteAction")}
                  >
                    <Trash2 size={12} />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
