import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { GROUP_CONTEXT_BUDGETS, GROUP_MEMORY_LIMIT, groupTextCost, type GroupChatConfig, type GroupDecision } from "@pi-desktop/shared";
import { Button, Select, SettingsToggle, Textarea } from "../../../components/ui";
import { employeesApi } from "../../../lib/employees-api";

export function GroupMemoryPanel({ sessionId, config, commit }: {
  sessionId: string;
  config: GroupChatConfig;
  commit: (patch: Partial<GroupChatConfig>) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<string>();
  const [decisions, setDecisions] = useState<GroupDecision[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const notes = draft ?? config.groupMemory ?? "";
  const cost = groupTextCost(notes);
  const ignored = config.ignoredDecisions ?? [];
  const budget = config.contextBudget ?? "auto";
  useEffect(() => {
    if (!open || config.autoMemory === false) return;
    let active = true;
    setUnavailable(false);
    void employeesApi.groupDecisions(sessionId).then((items) => {
      if (active) setDecisions(items);
    }).catch(() => { if (active) setUnavailable(true); });
    return () => { active = false; };
  }, [sessionId, open, config.autoMemory]);

  async function save(patch: Partial<GroupChatConfig>) {
    if (busy) return;
    setBusy(true);
    try {
      if (await commit(patch) && "groupMemory" in patch) setDraft(undefined);
    } finally {
      setBusy(false);
    }
  }

  return <details className="group-memory" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="emp-label">{t("groupChat.memory.title")} · {budget === "auto" ? t("groupChat.memory.automatic") : `${budget / 1000}K`}</summary>
    <section className="group-inspector-section">
      <label className="group-policy-field">
        <span className="emp-label">{t("groupChat.memory.budget")}</span>
        <Select disabled={busy} value={budget} onChange={(event) => {
          const contextBudget = GROUP_CONTEXT_BUDGETS.find((n) => n === Number(event.target.value));
          if (contextBudget || event.target.value === "auto") void save({ contextBudget });
        }}>
          <option value="auto">{t("groupChat.memory.automatic")}</option>
          <option value={12000}>{t("groupChat.memory.small")}</option>
          <option value={24000}>{t("groupChat.memory.medium")}</option>
          <option value={48000}>{t("groupChat.memory.large")}</option>
        </Select>
      </label>
      {(["autoMemory", "recallHistory"] as const).map((key) => {
        const label = t(key === "autoMemory" ? "groupChat.memory.auto" : "groupChat.memory.recall");
        return <div className="group-memory-row" key={key}><span>{label}</span>
          <SettingsToggle label={label} checked={config[key] !== false} disabled={busy}
            onChange={() => void save({ [key]: config[key] === false })} />
        </div>;
      })}
      <span className="emp-hint">{t("groupChat.memory.hint")}</span>
      <label className="group-policy-field">
        <span className="emp-label">{t("groupChat.memory.notes")} · {cost} / {GROUP_MEMORY_LIMIT}</span>
        <Textarea rows={4} value={notes} disabled={busy} onChange={(event) => setDraft(event.target.value)} />
      </label>
      {cost > GROUP_MEMORY_LIMIT && <span role="alert">{t("groupChat.memory.full")}</span>}
      <Button type="button" size="sm" disabled={busy || draft === undefined || cost > GROUP_MEMORY_LIMIT}
        onClick={() => void save({ groupMemory: notes.trim() })}>{t("groupChat.memory.save")}</Button>
      {config.autoMemory !== false && (unavailable ? <span role="alert">{t("groupChat.memory.unavailable")}</span> :
        decisions.map(({ messageId, text }) => {
          const skip = ignored.includes(messageId);
          return <div key={messageId} className="group-memory-row">
            <span>{skip ? <s>{text}</s> : text}</span>
            <Button type="button" variant="ghost" disabled={busy} size="sm" onClick={() => void save({
              ignoredDecisions: skip ? ignored.filter((id) => id !== messageId) : [...ignored, messageId],
            })}>{t(skip ? "groupChat.memory.restore" : "groupChat.memory.ignore")}</Button>
          </div>;
        }))}
    </section>
  </details>;
}
