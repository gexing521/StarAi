import type { PlanProblem } from "./group-plan-validation.ts";

export type DecisionProblem = { field: string; code: PlanProblem["code"] | "invalid_json" | "unknown_action" |
  "action_not_allowed" | "invalid_recipient" | "invalid_revision" | "missing_delivery_step" | "premature_completion" |
  "unsubstantiated_wait" | "invalid_choice" };

const advice: Record<DecisionProblem["code"], string> = {
  invalid_json: "Return one complete JSON object, no prose or fences.",
  unknown_action: "Use an action from allowedDecisions exactly.",
  action_not_allowed: "This action is unavailable now. Follow the current phase and allowedDecisions.",
  extra_field: "Remove all unlisted fields, including explanations and reasons.",
  missing_field: "Supply the required field using the exact decision or task schema.",
  invalid_field_type: "Use the required type and length. Use string ids, array dependencies and array outputs.",
  invalid_recipient: "Use one exact eligible candidate id from the list, never a role, broadcast or prior ineligible speaker.",
  ambiguous_recipient: "Use the unique roster id, not a shared display name.",
  invalid_task_owner: "Use an active roster id with a suitable job.",
  invalid_task_count: "Return a non-empty bounded task list or select an allowed single next step.",
  duplicate_task_id: "Give every task a unique short id and update its dependencies.",
  unknown_dependency: "Reference only ids present in this plan. Preserve the intended prerequisites.",
  dependency_cycle: "Remove circular and self dependencies; every chain must start with ready work.",
  role_violation: "Assign this work and its outputs to a qualified member.",
  lead_production_forbidden: "The opening lead cannot produce work. Only a dependent read-only review may use the lead.",
  review_output_forbidden: "A review delivers feedback as a message with outputs:[]; preserve dependencies. For all tasks use actual relative filenames, never output descriptions. Preserve required files with qualified workers, including the final export.",
  review_requires_input: "Review actual work: give the review a dependency on a prior task.",
  review_production_forbidden: "Separate the read-only assessment from production. Assign implementation to a qualified worker.",
  invalid_output_path: "Use unique project-relative file paths, without traversal, absolute paths or URLs.",
  missing_delivery_step: "Include a worker task producing the requested final file with a matching filename, not just a preview or review. Preserve review dependencies.",
  premature_completion: "Completion is not established. Continue required work or verification; never invent an output.",
  unsubstantiated_wait: "Never infer a user request from a peer handoff. Only a current verified user question can justify waiting.",
  invalid_revision: "Do not grant editing rights. Use a listed read-only review or blocked if correction is not authorized.",
  invalid_choice: "Return exactly one listed choice id.",
};

/** Only constant codes and locally constructed field locations cross the correction boundary. */
export function feedback(error: DecisionProblem) {
  return `The previous decision was invalid. ${JSON.stringify({ ...error, instruction: advice[error.code] })} Recheck the goal and evidence. Select one allowed decision. If a required approval is unclear, choose blocked, not permission.`;
}
