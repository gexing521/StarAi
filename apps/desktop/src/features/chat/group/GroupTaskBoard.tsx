import type { EmployeeProfile, GroupTask, GroupTaskNote, GroupTaskStatus } from "@pi-desktop/shared";
import { useTranslation } from "react-i18next";
import { cx } from "../../../components/ui";

const STATUS_KEYS: Record<GroupTaskStatus, string> = {
  pending: "groupChat.taskBoard.status.pending",
  running: "groupChat.taskBoard.status.running",
  done: "groupChat.taskBoard.status.done",
  failed: "groupChat.taskBoard.status.failed",
  blocked: "groupChat.taskBoard.status.blocked",
};

const NOTE_KEYS: Record<GroupTaskNote, string> = {
  failed: "groupChat.taskBoard.notes.failed",
  missingOutput: "groupChat.taskBoard.notes.missingOutput",
  upstream: "groupChat.taskBoard.notes.upstream",
  awaitingUser: "groupChat.taskBoard.notes.awaitingUser",
  unverified: "groupChat.taskBoard.notes.unverified",
};

/**
 * The coordinator's dependency-ordered plan for the current request. The main
 * process owns every status; this view only renders the latest run state.
 */
export function GroupTaskBoard({
  tasks, byId, running,
}: {
  tasks: readonly GroupTask[];
  byId: ReadonlyMap<string, EmployeeProfile>;
  running: boolean;
}) {
  const { t } = useTranslation();
  if (!tasks.length) return null;
  const titles = new Map(tasks.map((task) => [task.id, task.goalReview ? t("groupChat.goal.reviewTitle") : task.title]));
  const verdict = tasks.find(task => task.goalReview)?.reviewOutcome;
  const done = tasks.filter((task) => task.status === "done").length;
  return (
    <details className="group-task-board" data-testid="group-task-board" open={running || undefined}>
      <summary>
        <span className="group-task-board-title">{t("groupChat.taskBoard.title")}</span>
        <span className="group-task-board-progress">{t("groupChat.taskBoard.summary", { done, total: tasks.length })}</span>
        {verdict && <span role="status">{t(`groupChat.goal.verdict.${verdict}`)}</span>}
      </summary>
      <ol className="group-task-list">
        {tasks.map((task) => {
          const owner = byId.get(task.assigneeId)?.displayName ?? task.assigneeId;
          const meta = [
            t("groupChat.taskBoard.assignee", { name: owner }),
            task.dependsOn.length
              ? t("groupChat.taskBoard.dependsOn", { tasks: task.dependsOn.map((id) => titles.get(id) ?? id).join(", ") }) : "",
            task.outputs.length ? t("groupChat.taskBoard.outputs", { paths: task.outputs.join(", ") }) : "",
          ].filter(Boolean);
          return (
            <li key={task.id} className={cx("group-task", `is-${task.status}`)} data-task-id={task.id} data-status={task.status}>
              <span className="group-task-status">{t(STATUS_KEYS[task.status])}</span>
              <span className="group-task-body">
                <span className="group-task-title">{titles.get(task.id)}</span>
                <span className="group-task-meta">{meta.join(" · ")}</span>
                {task.note && !(task.goalReview && task.reviewOutcome && task.note === "failed") ? (
                  <span className="group-task-note">
                    {[t(NOTE_KEYS[task.note]), task.missingOutputs?.length
                      ? t("groupChat.taskBoard.missing", { paths: task.missingOutputs.join(", ") }) : ""]
                      .filter(Boolean).join(" · ")}
                  </span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ol>
    </details>
  );
}
