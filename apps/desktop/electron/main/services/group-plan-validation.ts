import { isAbsolute } from "node:path";
import { MAX_GROUP_TASKS, MAX_GROUP_TASK_OUTPUTS, hasGroupBroadcastMention, type EmployeeProfile, type GroupTask } from "@pi-desktop/shared";
import { taskFitsJob } from "./employee-scope.ts";
import { canReview, isReviewTitle, reviewCanPass } from "./group-review-policy.ts";

export type PlanProblem = {
  code: "invalid_task_count" | "extra_field" | "missing_field" | "invalid_field_type" | "duplicate_task_id" |
    "invalid_task_owner" | "ambiguous_recipient" | "invalid_output_path" | "role_violation" | "unknown_dependency" |
    "dependency_cycle" | "review_output_forbidden" | "lead_production_forbidden" | "review_requires_input" | "review_production_forbidden";
  field: string;
};
export type PlanResult = { tasks: GroupTask[]; error?: never } | { error: PlanProblem; tasks?: never };
const fail = (code: PlanProblem["code"], field: string): PlanResult => ({ error: { code, field } });
const keys = new Set(["id", "kind", "title", "assignee", "dependsOn", "outputs"]);

/** Resolve a whole, unique handle. A display name is never a permission grant. */
export function rosterMatches(value: unknown, roster: readonly EmployeeProfile[]) {
  if (typeof value !== "string" || !value.trim() || value.length > 160) return [];
  const handle = value.trim();
  const exact = roster.filter(m => m.id === handle);
  if (exact.length) return exact;
  if (hasGroupBroadcastMention(handle.startsWith("@") ? handle : `@${handle}`)) return [];
  const alias = handle.replace(/^@/u, "").replace(/^\{(.+)\}$/u, "$1").toLowerCase();
  if (alias.includes("@")) return [];
  return roster.filter(m => [m.id, m.displayName, m.name].some(n => n?.trim().toLowerCase() === alias));
}

export function validOutput(path: unknown): path is string {
  return typeof path === "string" && !!path.trim() && path === path.trim() && path.length <= 512 && !isAbsolute(path) &&
    !/[:`\u0000-\u001f]/u.test(path) && !path.split(/[/\\]/u).some(segment => !segment || segment === "." || segment === "..");
}

/** Validate newly supplied plans atomically. Only fenced legacy plans may omit ids or use assigneeId. */
export function validatePlan(raw: unknown, roster: readonly EmployeeProfile[], leadId?: string, legacy = false): PlanResult {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_GROUP_TASKS) return fail("invalid_task_count", "tasks");
  const tasks: GroupTask[] = [];
  const ids = new Set<string>();
  const paths = new Set<string>();
  for (const [i, item] of raw.entries()) {
    const field = `tasks[${i}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) return fail("invalid_field_type", field);
    const row = item as Record<string, unknown>;
    if (Object.keys(row).some(k => !keys.has(k) && !(legacy && k === "assigneeId"))) return fail("extra_field", field);
    const id = legacy && row.id === undefined ? `t${i + 1}` : row.id;
    if (typeof id !== "string" || !/^[\w-]{1,32}$/u.test(id)) return fail(id === undefined ? "missing_field" : "invalid_field_type", `${field}.id`);
    if (ids.has(id)) return fail("duplicate_task_id", `${field}.id`);
    ids.add(id);
    if (typeof row.title !== "string" || !row.title.trim() || row.title.length > 160 || /[\u0000-\u001f`]/u.test(row.title)) {
      return fail(row.title === undefined ? "missing_field" : "invalid_field_type", `${field}.title`);
    }
    const title = row.title.trim();
    const matches = rosterMatches(row.assignee ?? (legacy ? row.assigneeId : undefined), roster);
    const owner = matches[0];
    if (matches.length !== 1 || !owner || owner.enabled === false) return fail(matches.length > 1 ? "ambiguous_recipient" : "invalid_task_owner", `${field}.assignee`);
    const { dependsOn = [], outputs = [], kind } = row;
    if (!Array.isArray(dependsOn) || dependsOn.length > MAX_GROUP_TASKS || dependsOn.some(d => typeof d !== "string" || !d.trim())) return fail("invalid_field_type", `${field}.dependsOn`);
    if (!Array.isArray(outputs) || outputs.length > MAX_GROUP_TASK_OUTPUTS) return fail("invalid_field_type", `${field}.outputs`);
    if (kind !== undefined && kind !== "work" && kind !== "review") return fail("invalid_field_type", `${field}.kind`);
    const review = kind === "review" || (kind === undefined && owner.id === leadId && isReviewTitle(title));
    if (review) {
      if (!dependsOn.length) return fail("review_requires_input", `${field}.dependsOn`);
      if (outputs.length) return fail("review_output_forbidden", `${field}.outputs`);
      if (!canReview(title)) return fail("review_production_forbidden", `${field}.title`);
    } else if (owner.id === leadId) return fail("lead_production_forbidden", `${field}.assignee`);
    for (const path of outputs) {
      if (!validOutput(path) || paths.has(path.replaceAll("\\", "/"))) return fail("invalid_output_path", `${field}.outputs`);
      paths.add(path.replaceAll("\\", "/"));
    }
    if (!taskFitsJob(owner, title, outputs)) return fail("role_violation", `${field}.assignee`);
    tasks.push({ id, title, assigneeId: owner.id, ...(review ? { kind: "review" } : kind ? { kind } : {}),
      status: "pending", dependsOn: [...new Set(dependsOn.map(d => d.trim()))], outputs: [...outputs] });
  }
  for (const [i, task] of tasks.entries()) {
    const missing = task.dependsOn.findIndex(d => !ids.has(d));
    if (missing >= 0) return fail("unknown_dependency", `tasks[${i}].dependsOn[${missing}]`);
  }
  const ready = new Set<string>();
  for (let i = 0; i < tasks.length; i++) {
    const next = tasks.find(t => !ready.has(t.id) && t.dependsOn.every(d => ready.has(d)));
    if (!next) return fail("dependency_cycle", "tasks");
    ready.add(next.id);
  }
  return { tasks };
}

/** Validate a snapshot without reinterpreting legacy work as a review or resetting finished tasks. */
export function restorablePlan(tasks: readonly GroupTask[], lead: EmployeeProfile, roster: readonly EmployeeProfile[]) {
  if (!Array.isArray(tasks) || !tasks.length || tasks.length > MAX_GROUP_TASKS || !roster.some(m => m.id === lead.id && m.enabled !== false)) return false;
  if (tasks.some(t => !t || !Array.isArray(t.dependsOn) || !Array.isArray(t.outputs) || !["pending", "running", "done", "failed", "blocked"].includes(t.status) ||
    !roster.some(m => m.id === t.assigneeId) || (t.kind !== "review" && t.reviewOutcome !== undefined))) return false;
  if (!validatePlan(tasks.map(t => ({ id: t.id, title: t.title, assignee: t.assigneeId, kind: t.kind ?? "work",
    dependsOn: t.dependsOn, outputs: t.outputs })), roster, lead.id).tasks) return false;
  if (!tasks.some(t => t.kind === "review")) return true;
  return tasks.every(t => {
    if ((t.status === "done" || t.status === "running") && !t.dependsOn.every((id: string) =>
      tasks.some(input => input.id === id && input.status === "done" && !input.note))) return false;
    if (t.kind !== "review") return true;
    if (t.status === "done") return !t.note && reviewCanPass(tasks, t.id, t.reviewOutcome);
    if (t.reviewOutcome === undefined) return true;
    return t.status === "blocked" && t.note === "failed" &&
      (t.reviewOutcome === "blocked" || (t.reviewOutcome === "changes_requested" && !reviewCanPass(tasks, t.id, t.reviewOutcome)));
  });
}
