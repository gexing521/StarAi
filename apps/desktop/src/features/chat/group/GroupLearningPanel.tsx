import { useMemo, useState } from "react";
import type {
  EmployeeProfile,
  GroupChatConfig,
  GroupLearningProposal,
  SessionSummary,
} from "@pi-desktop/shared";
import { Check, Edit3, Eye, Sparkles, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge, Button, Checkbox, Input, Select, Textarea } from "../../../components/ui";
import { employeesApi } from "../../../lib/employees-api";
import { useAppStore } from "../../../stores/app-store";
import { useEmployeesStore } from "../../../stores/employees-store";

type DiffLine = { type: "context" | "add" | "del"; text: string };

/** Lightweight LCS line diff bounded for concise Markdown documents. */
function computeLineDiff(before: string, after: string): DiffLine[] {
  const a = before ? before.split("\n") : [];
  const b = after ? after.split("\n") : [];
  if (a.length === 0) return b.map((text) => ({ type: "add", text }));
  if (b.length === 0) return a.map((text) => ({ type: "del", text }));
  if (a.length * b.length > 60_000) {
    return [
      ...a.slice(0, 80).map((text) => ({ type: "del" as const, text })),
      ...b.slice(0, 120).map((text) => ({ type: "add" as const, text })),
    ];
  }
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i]![j] = a[i] === b[j]
        ? dp[i + 1]![j + 1]! + 1
        : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ type: "context", text: a[i]! });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ type: "del", text: a[i]! });
      i += 1;
    } else {
      out.push({ type: "add", text: b[j]! });
      j += 1;
    }
  }
  while (i < m) out.push({ type: "del", text: a[i++]! });
  while (j < n) out.push({ type: "add", text: b[j++]! });
  return out;
}

function ProposalCard({
  session,
  config,
  byId,
  proposal,
  onApplied,
  onDismiss,
}: {
  session: SessionSummary;
  config: GroupChatConfig;
  byId: Map<string, EmployeeProfile>;
  proposal: GroupLearningProposal;
  onApplied: (id: string) => void;
  onDismiss: (id: string) => void;
}) {
  const { t } = useTranslation();
  const showToast = useAppStore((s) => s.showToast);
  const [draft, setDraft] = useState<GroupLearningProposal>(proposal);
  const [editing, setEditing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [appliedTarget, setAppliedTarget] = useState<string | null>(null);

  const diffLines = useMemo(
    () => computeLineDiff(draft.beforeContent, draft.afterContent),
    [draft.beforeContent, draft.afterContent],
  );

  const toggleBind = (empId: string) => {
    const current = draft.bindToEmployeeIds ?? [];
    const next = current.includes(empId)
      ? current.filter((id) => id !== empId)
      : [...current, empId];
    setDraft((prev) => ({ ...prev, bindToEmployeeIds: next }));
  };

  const handleApply = async () => {
    setApplying(true);
    try {
      const res = await employeesApi.applyGroupLearning(session.id, draft);
      setAppliedTarget(res.targetId);
      onApplied(draft.id);
      if (draft.kind === "employee-instruction" || (res.boundEmployeeIds?.length ?? 0) > 0) {
        void useEmployeesStore.getState().refreshEmployees();
      }
      showToast(
        t(
          draft.kind === "skill"
            ? "groupChat.learning.appliedSkillToast"
            : "groupChat.learning.appliedInstructionToast",
          { target: res.targetId },
        ),
        { variant: "info" },
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setApplying(false);
    }
  };

  const badgeLabel = draft.kind === "employee-instruction"
    ? t("groupChat.learning.kindInstruction")
    : draft.action === "update"
      ? t("groupChat.learning.kindSkillUpdate")
      : t("groupChat.learning.kindSkillCreate");

  return (
    <div className="group-learning-card" data-testid={`group-learning-card-${draft.id}`}>
      <div className="group-learning-card-head">
        <div className="group-learning-card-title-wrap">
          <Badge tone={draft.kind === "skill" ? "success" : "neutral"}>{badgeLabel}</Badge>
          <span className="group-learning-card-title">
            {draft.title}
            {draft.kind === "skill" && draft.slug ? ` (${draft.slug})` : ""}
            {draft.kind === "employee-instruction" && draft.employeeName ? ` · ${draft.employeeName}` : ""}
          </span>
        </div>
        {!appliedTarget && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setEditing((v) => !v)}
            aria-label={t(editing ? "groupChat.learning.previewDiff" : "groupChat.learning.editDraft")}
          >
            {editing ? <Eye size={12} /> : <Edit3 size={12} />}
            <span>{t(editing ? "groupChat.learning.previewDiff" : "groupChat.learning.editDraft")}</span>
          </Button>
        )}
      </div>

      <p className="emp-hint group-learning-summary">{draft.summary}</p>

      {draft.kind === "skill" && !appliedTarget && (
        <div className="group-learning-meta">
          <label className="group-policy-field">
            <span className="emp-label">{t("groupChat.learning.scopeLabel")}</span>
            <Select
              value={draft.level ?? "global"}
              disabled={applying || draft.action === "update" || !session.projectPath}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  level: e.target.value === "project" ? "project" : "global",
                }))
              }
            >
              <option value="global">{t("groupChat.learning.scopeGlobal")}</option>
              {session.projectPath ? (
                <option value="project">{t("groupChat.learning.scopeProject")}</option>
              ) : null}
            </Select>
          </label>
          <div className="group-learning-bind-group">
            <span className="emp-label">{t("groupChat.learning.bindMembers")}</span>
            <div className="group-learning-bind-list">
              {config.memberIds.map((empId) => {
                const name = byId.get(empId)?.displayName ?? empId;
                return (
                  <Checkbox
                    key={empId}
                    checked={(draft.bindToEmployeeIds ?? []).includes(empId)}
                    onChange={() => toggleBind(empId)}
                    label={name}
                  />
                );
              })}
            </div>
          </div>
        </div>
      )}

      {editing && !appliedTarget ? (
        <div className="group-learning-editor">
          {draft.kind === "skill" && (
            <>
              <Input
                value={draft.title}
                onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
                placeholder={t("groupChat.learning.titlePlaceholder")}
              />
              <Input
                value={draft.description}
                onChange={(e) => setDraft((prev) => ({ ...prev, description: e.target.value }))}
                placeholder={t("groupChat.learning.descPlaceholder")}
              />
            </>
          )}
          <Textarea
            rows={8}
            value={draft.afterContent}
            onChange={(e) => setDraft((prev) => ({ ...prev, afterContent: e.target.value }))}
          />
        </div>
      ) : (
        <pre className="group-diff-view" aria-label={t("groupChat.learning.diffLabel")}>
          {diffLines.map((line, index) => (
            <div key={index} className={`group-diff-line is-${line.type}`}>
              <span className="group-diff-gutter">
                {line.type === "add" ? "+" : line.type === "del" ? "-" : " "}
              </span>
              <span className="group-diff-text">{line.text || " "}</span>
            </div>
          ))}
        </pre>
      )}

      <div className="group-learning-actions">
        {appliedTarget ? (
          <Badge tone="success">
            <Check size={11} />
            <span>{t("groupChat.learning.appliedLabel", { target: appliedTarget })}</span>
          </Badge>
        ) : (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={applying}
              onClick={() => onDismiss(draft.id)}
            >
              <X size={12} />
              <span>{t("groupChat.learning.dismiss")}</span>
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={applying || !draft.afterContent.trim()}
              onClick={() => void handleApply()}
              data-testid={`group-learning-apply-${draft.id}`}
            >
              <Check size={12} />
              <span>{applying ? t("groupChat.learning.applying") : t("groupChat.learning.approve")}</span>
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

export function GroupLearningPanel({
  session,
  config,
  byId,
}: {
  session: SessionSummary;
  config: GroupChatConfig;
  byId: Map<string, EmployeeProfile>;
}) {
  const { t } = useTranslation();
  const showToast = useAppStore((s) => s.showToast);
  const [loading, setLoading] = useState(false);
  const [proposals, setProposals] = useState<GroupLearningProposal[]>([]);
  const [emptyReason, setEmptyReason] = useState<string | null>(null);

  const handlePropose = async () => {
    setLoading(true);
    setEmptyReason(null);
    try {
      const res = await employeesApi.proposeGroupLearning(session.id);
      setProposals(res.proposals);
      if (res.proposals.length === 0) {
        setEmptyReason(res.emptyReason ?? "no_reusable_patterns");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { variant: "error" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="group-inspector-section group-learning-panel" data-testid="group-learning-panel">
      <div className="employees-section-head">
        <span className="emp-label">{t("groupChat.learning.title")}</span>
        <Button
          size="sm"
          variant="primary"
          disabled={loading}
          onClick={() => void handlePropose()}
          data-testid="group-learning-propose-btn"
        >
          <Sparkles size={12} />
          <span>{loading ? t("groupChat.learning.analyzing") : t("groupChat.learning.proposeAction")}</span>
        </Button>
      </div>
      <span className="emp-hint">{t("groupChat.learning.hint")}</span>

      {emptyReason && (
        <div className="group-member-picker-empty">
          {t(
            emptyReason === "insufficient_history"
              ? "groupChat.learning.emptyInsufficient"
              : "groupChat.learning.emptyNoPatterns",
          )}
        </div>
      )}

      {proposals.length > 0 && (
        <div className="group-learning-list">
          {proposals.map((proposal) => (
            <ProposalCard
              key={proposal.id}
              session={session}
              config={config}
              byId={byId}
              proposal={proposal}
              onApplied={() => {}}
              onDismiss={(id) => setProposals((prev) => prev.filter((item) => item.id !== id))}
            />
          ))}
        </div>
      )}
    </section>
  );
}
