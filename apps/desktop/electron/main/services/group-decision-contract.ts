import type { EmployeeProfile, GroupTask, UiMessage } from "@pi-desktop/shared";
import type { GroupOrchestratorDeps } from "./group-deps.ts";
import type { DecisionProblem } from "./group-decision-feedback.ts";
import { coversDelivery } from "./group-delivery-check.ts";
import { rosterMatches, validatePlan } from "./group-plan-validation.ts";
import { validateRevision, type RelayRevision } from "./group-return-review.ts";
import { extractFirstJsonObject, parseRouterJsonResponse } from "./group-router.ts";

export type Observation = Parameters<NonNullable<GroupOrchestratorDeps["recordDecision"]>>[1];
export type Review = {
  phase: Observation["phase"];
  round: number;
  remainingTurns: number;
  replies: readonly UiMessage[];
  suggested?: string;
  tasks?: readonly GroupTask[];
  tools?: import("./group-tools.ts").GroupToolRun;
  audit?: boolean;
  continuous?: boolean;
  fixed?: boolean;
  /** Only a live, unfinished production relay may open a board after its brief. */
  productionLead?: string;
  revisionOnly?: string[];
  revisionGoal?: string;
  interrupted?: { owner: string; failure: string };
};
export type Terminal = { action: "wait"; owner: string } | { action: "done" } | { action: "blocked" };
type Decision = Terminal | { action: "plan"; tasks: GroupTask[]; lead: string }
  | { action: "continue"; next?: string; revision?: RelayRevision } | { action: "recover"; next: string; task?: string };
type Parsed = { decision: Decision; error?: never } | { error: DecisionProblem; decision?: never };
const fail = (code: DecisionProblem["code"], field: string): Parsed => ({ error: { code, field } });
type Option = { action: Decision["action"]; next?: string; owner?: string; task?: string };

/** The examples, admission rules and restricted retry are all derived from this turn's options. */
export function decisionContract(input: Review, roster: EmployeeProfile[], members: readonly EmployeeProfile[],
  candidates: string[], waitOwners: string[], canFinish: boolean, goal: string) {
  const last = input.replies.at(-1);
  const lead = input.productionLead ?? last?.senderEmployeeId;
  const { tasks, interrupted, fixed } = input;
  const allowed: Option[] = [];
  if (interrupted) allowed.push({ action: "recover", next: interrupted.owner });
  else if (tasks || fixed) {
    allowed.push({ action: "continue" });
    for (const t of tasks ?? []) if (t.note === "missingOutput" && t.status === "failed" && t.kind !== "review") {
      for (const next of candidates) allowed.push({ action: "recover", next, task: t.id });
    }
  } else {
    for (const next of candidates) allowed.push({ action: "continue", next }, { action: "recover", next });
    if ((input.phase === "brief" || input.productionLead) && lead && roster.some(m => m.id === lead)) allowed.push({ action: "plan" });
  }
  for (const owner of new Set(waitOwners)) allowed.push({ action: "wait", owner });
  allowed.push({ action: "blocked" });
  if (canFinish) allowed.push({ action: "done" });
  const canPlan = allowed.some(d => d.action === "plan");
  const choices = input.phase === "brief" && canPlan && input.continuous && !waitOwners.length && !last?.routeMeta?.directed &&
    !input.replies.some(r => r.status !== "complete") ? allowed.filter(d => d.action === "continue" || d.action === "blocked")
      .map((d, i) => ({ choice: String(i + 1), ...d })) : [];
  const parse = (raw: string, restricted: boolean): Parsed => {
    if (raw.length > 16_000) return fail("invalid_json", "decision");
    if (restricted) {
      let pick: unknown;
      try { pick = JSON.parse(raw); } catch { return fail("invalid_json", "choice"); }
      if (!pick || typeof pick !== "object" || !("choice" in pick) || Object.keys(pick).length !== 1) return fail("invalid_choice", "choice");
      const selected = choices.find(c => c.choice === pick.choice);
      if (!selected) return fail("invalid_choice", "choice");
      return { decision: selected.next ? { action: "continue", next: selected.next } : { action: "blocked" } };
    }
    const row = extractFirstJsonObject(raw, value => Object.hasOwn(value, "action") ||
      ["nextSpeakers", "done", "summarize"].some(k => Object.hasOwn(value, k)), 16_000);
    if (!row) return fail("invalid_json", "decision");
    const only = (...keys: string[]) => Object.keys(row).every(k => k === "action" || keys.includes(k));
    const action = row.action;
    if (action === undefined && !tasks && !fixed && !interrupted && only("nextSpeakers", "done", "summarize", "reason")) {
      const legacy = parseRouterJsonResponse(JSON.stringify(row), true);
      const owner = legacy?.nextSpeakers[0];
      if (owner && candidates.includes(owner) && !input.replies.some(m => m.senderEmployeeId === owner)) return { decision: { action: "continue", next: owner } };
      if (legacy?.done && !owner && input.round > 1 && canFinish) return { decision: { action: "done" } };
      return fail("invalid_field_type", "nextSpeakers");
    }
    const options = allowed.filter(d => d.action === action);
    // An exact correction is a distinct grant, never an ordinary return or recovery.
    if (action === "continue" && only("next", "revision") && Object.hasOwn(row, "revision") && !tasks && !fixed && !interrupted) {
      const member = roster.find(m => m.id === row.next);
      const revision = member && input.continuous && input.audit && input.revisionGoal &&
        (options.some(d => d.next === member.id) || input.revisionOnly?.includes(member.id)) &&
        validateRevision(row.revision, member, input.revisionGoal, input.replies);
      return revision && member ? { decision: { action, next: member.id, revision } } : fail("invalid_revision", "revision");
    }
    if (action === "wait") {
      const matches = row.owner === undefined ? [] : rosterMatches(row.owner, members);
      const owner = row.owner === undefined ? last?.senderEmployeeId : matches.length === 1 ? matches[0].id : undefined;
      return only("owner") && owner && options.some(d => d.owner === owner) ? { decision: { action, owner } } : fail("unsubstantiated_wait", "owner");
    }
    if (action === "done" && !canFinish) return fail("premature_completion", "action");
    if (!options.length) return fail(["continue", "plan", "recover"].includes(String(action)) ? "action_not_allowed" : "unknown_action", "action");
    if (action === "blocked" || action === "done") return only() ? { decision: { action } } : fail("extra_field", "decision");
    if (action === "plan" && lead) {
      if (!only("tasks")) return fail("extra_field", "decision");
      const checked = validatePlan(row.tasks, roster, lead);
      if (checked.error) return { error: checked.error };
      const outputs = checked.tasks.filter(t => t.kind !== "review" && t.outputs.length);
      if (input.productionLead && !outputs.length) return fail("missing_delivery_step", "tasks");
      if (!coversDelivery(input.productionLead ? outputs : checked.tasks, goal)) return fail("missing_delivery_step", "tasks");
      return { decision: { action, tasks: checked.tasks, lead } };
    }
    if (action !== "continue" && action !== "recover") return fail("unknown_action", "action");
    if (action === "continue" && (tasks || fixed)) return only() ? { decision: { action } } : fail("extra_field", "decision");
    const matches = rosterMatches(row.next, members);
    if (matches.length > 1) return fail("ambiguous_recipient", "next");
    const next = matches[0]?.id;
    if (!next || !options.some(d => d.next === next)) return fail("invalid_recipient", "next");
    if (interrupted && row.next !== interrupted.owner) return fail("invalid_recipient", "next");
    if (action === "recover" && tasks && !interrupted) {
      if (!only("next", "task")) return fail("extra_field", "decision");
      if (typeof row.task !== "string" || !options.some(d => d.task === row.task && d.next === next)) return fail("invalid_task_owner", "task");
      return { decision: { action, next, task: row.task } };
    }
    return only("next") ? { decision: { action, next } } : fail("extra_field", "decision");
  };
  return { allowed, choices, canPlan, parse };
}
