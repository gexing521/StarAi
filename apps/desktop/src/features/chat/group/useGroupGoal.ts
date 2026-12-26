import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  goalMemberIds, MAX_GROUP_GOAL_LENGTH, MAX_GROUP_MEMBERS, MAX_SESSION_TITLE_LENGTH,
  MIN_GROUP_MEMBERS, type ComposerPastedFile, type EmployeeProfile, type GroupGoalPlan,
} from "@pi-desktop/shared";
import { api } from "../../../lib/api";
import { importComposerTransferFiles } from "../../../lib/composer-drop";
import { employeesApi } from "../../../lib/employees-api";
import { groupActionErrorCode } from "../../../lib/group-action-error";
import { useAppStore } from "../../../stores/app-store";
import { useEmployeesStore } from "../../../stores/employees-store";
import { goalInputType } from "./goal-files";

type Proposal = Awaited<ReturnType<typeof employeesApi.planGroupGoal>>;
type Operation = { requestId?: string; stale: boolean };
type GoalError = "missing" | "invalid" | "failed" | "createFailed" | "sendFailed" | "staleTeam" |
  "needsEngineer" | "invalidPlan" | "storageUnavailable" |
  "workspaceRequired" | "modelRequired" | "timeout" | "rateLimit" | "connection" | "providerError" | "fileFailed";

function planningIssue(code: string | null): GoalError {
  switch (code) {
    case "NOT_FOUND": return "missing";
    case "INVALID_ARGUMENT": return "invalid";
    case "GROUP_GOAL_NEEDS_ENGINEER": return "needsEngineer";
    case "GROUP_GOAL_PLAN_INVALID": return "invalidPlan";
    case "GROUP_GOAL_STORAGE_UNAVAILABLE": return "storageUnavailable";
    case "WORKSPACE_REQUIRED": return "workspaceRequired";
    case "MODEL_NOT_CONFIGURED":
    case "PROVIDER_SECRET_MISSING":
    case "PROVIDER_UNAUTHORIZED":
    case "STARAI_LOGIN_REQUIRED": return "modelRequired";
    case "TIMEOUT": return "timeout";
    case "PROVIDER_ERROR":
    case "EMPTY_COMPLETION": return "providerError";
    case "PROVIDER_RATE_LIMITED": return "rateLimit";
    case "NETWORK_ERROR":
    case "STREAM_FAILED": return "connection";
    default: return "failed";
  }
}

function eligibleExperts(employees: EmployeeProfile[], proposal?: Proposal) {
  return employees.filter(e => e.enabled !== false && (!proposal || proposal.eligibleIds.includes(e.id)));
}

// Permit temporary conflicts while swapping two experts, never on launch.
function assignmentError({ plan, ownerIdsByTask }: Proposal, experts: EmployeeProfile[]) {
  const ids = goalMemberIds(plan);
  if (plan.tasks.some(task => task.assignee === plan.leaderId)) return "conflict";
  if (ownerIdsByTask && plan.tasks.some((task, i) => !ownerIdsByTask[i]?.includes(task.assignee))) return "invalid";
  if (!plan.tasks.length || ids.length > MAX_GROUP_MEMBERS || ids.some(id => !experts.some(e => e.id === id))) return "invalid";
}

export function useGroupGoal(onClose: () => void, projectPath: string | null) {
  const { t } = useTranslation();
  const employees = useEmployeesStore(s => s.employees);
  const ready = useEmployeesStore(s => s.loaded && !s.loading);
  const [goal, setGoal] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const imported = useRef<ComposerPastedFile[] | undefined>(undefined);
  const [replaceFiles, setReplaceFiles] = useState(false);
  const [proposal, setProposal] = useState<Proposal>();
  const [error, setError] = useState<GoalError>();
  const [phase, setPhase] = useState<"idle" | "planning" | "launching">("idle");
  const [sessionId, setSessionId] = useState<string>();
  const active = useRef<Operation | null>(null);

  const cancelPlanning = useCallback(() => {
    const op = active.current;
    if (!op?.requestId) return;
    active.current = null;
    setPhase("idle");
    // Fence locally first: cancellation can race a completed IPC response.
    void employeesApi.cancelGroupGoal(op.requestId).catch(() => {
      console.warn("Could not cancel group planning in the main process");
    });
  }, []);

  useLayoutEffect(() => {
    // A synchronous subscription also catches a project switch and back in one render.
    const unsubscribe = useAppStore.subscribe((next, previous) => {
      if (next.activeProjectPath === previous.activeProjectPath) return;
      cancelPlanning();
      if (active.current) active.current.stale = true;
      setProposal(undefined);
      setError(undefined);
    });
    return () => {
      unsubscribe();
      cancelPlanning();
      active.current = null;
    };
  }, [cancelPlanning]);

  const experts = eligibleExperts(employees, proposal);
  const missing = ready && (experts.length < MIN_GROUP_MEMBERS || error === "missing");
  const invalid = proposal && assignmentError(proposal, experts);
  const staleTeam = sessionId && (!proposal || error === "staleTeam");
  const issue = staleTeam ? "staleTeam" : missing ? "missing" : invalid ?? error;
  const locked = phase === "launching" || !!sessionId;
  const filesLocked = phase === "launching" || (!!sessionId && !replaceFiles);
  const canPlan = ready && phase === "idle" && !sessionId && !!goal.trim() && goal.length <= MAX_GROUP_GOAL_LENGTH &&
    eligibleExperts(employees).length >= MIN_GROUP_MEMBERS;
  const canLaunch = !invalid && !staleTeam && (canPlan || (!!sessionId && ready && phase === "idle"));

  function resetPlan() {
    if (locked) return;
    cancelPlanning();
    setProposal(undefined);
    setError(undefined);
  }

  function editGoal(text: string) {
    if (locked) return;
    resetPlan();
    setGoal(text);
  }

  function editFiles(next: File[]) {
    if (filesLocked) return;
    if (!sessionId) resetPlan();
    else setError(undefined);
    imported.current = undefined;
    setFiles(next);
  }

  function retryFiles() {
    imported.current = undefined;
    setReplaceFiles(true);
    setError("fileFailed");
  }

  function editPlan(plan: GroupGoalPlan) {
    if (!proposal || locked || active.current) return;
    setProposal({ ...proposal, plan });
    setError(undefined);
  }

  async function run(action: "preview" | "launch") {
    if (active.current || !(action === "preview" ? canPlan : canLaunch)) return;
    const op: Operation = { stale: false };
    active.current = op;
    setError(undefined);
    let id = sessionId;
    const current = () => active.current === op && !op.stale;
    const app = useAppStore.getState();
    try {
      let result = proposal;
      if (!result || action === "preview") {
        setPhase("planning");
        setProposal(undefined);
        op.requestId = crypto.randomUUID();
        result = await employeesApi.planGroupGoal({ goal, projectPath: projectPath ?? undefined, requestId: op.requestId,
          ...(files.length ? { inputTypes: files.map(goalInputType) } : {}) });
        if (!current()) return;
        op.requestId = undefined;
        setProposal(result);
      }
      const { plan } = result;
      const store = useEmployeesStore.getState();
      if (action === "preview" || assignmentError(result, eligibleExperts(store.employees, result))) return;
      setPhase("launching");
      if (!id) {
        const created = await store.createGroupChat({
          title: goal.trim().replace(/\s+/g, " ").slice(0, MAX_SESSION_TITLE_LENGTH),
          memberIds: goalMemberIds(plan), leaderId: plan.leaderId, mode: "handoff",
          projectPath, continuousHandoff: false, maxRounds: 6, deferOpen: true,
        });
        if (!created) {
          if (current()) setError("createFailed");
          return;
        }
        // Once the team exists, retries can only send to it, never create again.
        id = created;
        setSessionId(id);
      }
      await app.refreshSessions();
      if (!current()) return;
      // A lost IPC acknowledgement may already have produced a run in this new team.
      if (!useEmployeesStore.getState().groupRunStates[id]) {
        // A preview has no session. Register native files and materialize clipboard
        // data only once the team exists, then reuse those references on send retry.
        if (files.length && !imported.current) {
          try {
            const attachments = await importComposerTransferFiles(id, files, api);
            if (!current()) return;
            if (attachments.length !== files.length || attachments.some(file => !file?.path)) {
              throw new Error("Incomplete goal attachment import");
            }
            imported.current = attachments;
          } catch {
            if (current()) retryFiles();
            return;
          }
        }
        setReplaceFiles(false);
        const sent = await employeesApi.sendGroupMessage({ sessionId: id, text: goal, goalPlan: plan,
          ...(imported.current?.length ? { attachments: imported.current } : {}) });
        if (!current()) return;
        if (!sent.ok) {
          setError("sendFailed");
          return;
        }
      }
      // Navigation may unmount the directory dialog. Never offer to resend an accepted goal.
      onClose();
      void app.selectSession(id).catch(() => app.showToast(t("groupChat.goal.openFailed"), { variant: "error" }));
    } catch (err) {
      if (!current()) return;
      const code = groupActionErrorCode(err);
      // A live selection may disappear between import and message preparation.
      if (id && imported.current?.length && (code === "FILE_NOT_FOUND" || code === "PATH_OUTSIDE_WORKSPACE")) {
        retryFiles();
        return;
      }
      if (code === "GROUP_GOAL_STORAGE_UNAVAILABLE") setError("storageUnavailable");
      else if (id) setError(code === "INVALID_ARGUMENT" || code === "NOT_FOUND" ? "staleTeam" : "sendFailed");
      else if (!op.requestId) setError("createFailed");
      else setError(planningIssue(code));
    } finally {
      if (active.current === op) {
        active.current = null;
        setPhase("idle");
      }
    }
  }

  return {
    goal, plan: proposal?.plan, experts, issue, missing, locked, canPlan, canLaunch, phase,
    ownerIdsByTask: proposal?.ownerIdsByTask, temporary: !projectPath,
    files, filesLocked, editFiles, editGoal, editPlan, resetPlan, cancelPlanning, run, retrySend: !!sessionId,
  };
}
