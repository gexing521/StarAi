import { ListChecks, ShieldCheck, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, Select } from "../../../components/ui";
import { useEmployeesStore } from "../../../stores/employees-store";
import { GroupGoalInput } from "./GroupGoalInput";
import type { useGroupGoal } from "./useGroupGoal";

type Goal = ReturnType<typeof useGroupGoal>;

function GoalPlan({ goal }: { goal: Goal }) {
  const { t } = useTranslation();
  const { plan, experts, locked, editPlan } = goal;
  if (!plan) return null;
  const options = (ids?: readonly string[]) => experts.filter(e => !ids || ids.includes(e.id)).map(e => (
    <option key={e.id} value={e.id}>{e.displayName}{e.role && ` · ${e.role}`}</option>
  ));
  const order = new Map(plan.tasks.map((task, index) => [task.id, index + 1]));
  return (
    <ol className="group-goal-plan" aria-label={t("groupChat.goal.preview")}>
      {plan.tasks.map((task, index) => (
        <li key={task.id}>
          <span className="group-goal-step">{index + 1}</span>
          <div>
            <strong>{task.title}</strong>
            {task.dependsOn.length > 0 && <p>{t("groupChat.goal.after", { steps: task.dependsOn.map(id => order.get(id)).join(", ") })}</p>}
            {task.outputs.length > 0 && <p>{t("groupChat.goal.outputs")} {task.outputs.join(" · ")}</p>}
          </div>
          <Select aria-label={t("groupChat.goal.owner", { step: index + 1 })} disabled={locked}
            value={task.assignee} aria-invalid={task.assignee === plan.leaderId}
            onChange={event => editPlan({ ...plan, tasks: plan.tasks.map(item => item === task
              ? { ...item, assignee: event.target.value } : item) })}>
            {options(goal.ownerIdsByTask?.[index])}
          </Select>
        </li>
      ))}
      <li className="group-goal-review">
        <ShieldCheck size={17} aria-hidden />
        <div>
          <strong>{t("groupChat.goal.reviewTitle")}</strong>
          <p>{t("groupChat.goal.reviewHint")}</p>
        </div>
        <Select aria-label={t("groupChat.goal.reviewTitle")} disabled={locked} value={plan.leaderId}
          onChange={event => editPlan({ ...plan, leaderId: event.target.value })}>
          {options()}
        </Select>
      </li>
    </ol>
  );
}

export function GroupGoalPanel({ goal, busy, onManage, onInstall }: {
  goal: Goal;
  busy: boolean;
  onManage: () => void;
  onInstall?: () => void;
}) {
  const { t } = useTranslation();
  const loaded = useEmployeesStore(s => s.loaded);
  const loading = useEmployeesStore(s => s.loading);
  return (
    <div className="group-create-body group-goal-body">
      <GroupGoalInput goal={goal} busy={busy} />
      {!loaded ? (loading ? <p role="status">{t("groupChat.goal.loading")}</p> : (
        <div role="alert">{t("groupChat.goal.loadFailed")} <Button type="button" size="sm"
          onClick={() => void useEmployeesStore.getState().refreshEmployees()}>{t("groupChat.goal.retry")}</Button></div>
      )) : (goal.missing || goal.issue === "needsEngineer") && !goal.retrySend ? (
        <div className="group-goal-setup">
          {goal.missing && <p role="alert">{t("groupChat.goal.missing")}</p>}
          {onInstall && <Button type="button" size="sm" className="group-install-starters" disabled={busy} onClick={onInstall}>
            <Sparkles size={13} aria-hidden />{t("groupChat.goal.install")}
          </Button>}
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onManage}>{t("groupChat.create.manage")}</Button>
        </div>
      ) : goal.plan ? <>
        <GoalPlan goal={goal} />
        {goal.temporary && goal.plan.tasks.some(task => task.outputs.length > 0) && (
          <p className="emp-hint group-goal-storage">{t("groupChat.goal.temporaryFiles")}</p>
        )}
      </> : (
        <p className="emp-hint">{t("groupChat.goal.hint")}</p>
      )}
    </div>
  );
}

export function GroupGoalActions({ goal, busy }: { goal: Goal; busy: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      {!goal.retrySend && <Button type="button" className="group-goal-preview" disabled={busy || !goal.canPlan}
        onClick={() => void goal.run("preview")}>
        <ListChecks size={15} aria-hidden />{goal.plan ? t("groupChat.goal.replan") : t("groupChat.goal.preview")}
      </Button>}
      <Button type="submit" variant="primary" disabled={busy || !goal.canLaunch}>
        <Sparkles size={14} aria-hidden />{goal.retrySend ? t("groupChat.goal.retry")
          : goal.plan ? t("groupChat.goal.launch") : t("groupChat.goal.auto")}
      </Button>
    </>
  );
}
