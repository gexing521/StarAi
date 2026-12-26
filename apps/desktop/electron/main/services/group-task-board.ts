import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  MAX_GROUP_PARALLEL_SPEAKERS,
  type EmployeeProfile, type GroupTask, type UiMessage,
} from "@pi-desktop/shared";
import type { GroupRoundPlan } from "./group-router.ts";
import { taskFitsJob } from "./employee-scope.ts";
import { restorablePlan, validatePlan } from "./group-plan-validation.ts";
import { reviewCanPass, reviewOutcome, REVIEW_INSTRUCTION, terminalReview } from "./group-review-policy.ts";

/**
 * A coordinator turns a request into a dependency-ordered task board. Its
 * reply carries one fenced `group-tasks` JSON array; the main process, not
 * the model, then decides who runs when: independent tasks in parallel,
 * dependent tasks only after every input is done and its declared outputs
 * exist, and a failed input blocks what depends on it.
 */

const PLAN_FENCE = /```group-tasks[^\n]*\n([\s\S]*?)```/u;
const OPEN_FENCE = /```group-tasks[\s\S]*$/u;

/** Hide the plan block, including one still streaming, from visible text. */
export function stripTaskPlan(text: string): string {
  return text.replace(PLAN_FENCE, "").replace(OPEN_FENCE, "").replace(/\n{3,}/gu, "\n\n").trim();
}

/**
 * Parse and validate the coordinator's plan. Anything doubtful rejects the
 * whole plan, so the request keeps the fixed crew schedule instead of running
 * half a board: unknown or ambiguous owners, unknown or cyclic dependencies,
 * duplicate ids, empty titles, or too many tasks or outputs.
 */
export function parseTaskPlan(text: string, roster: readonly EmployeeProfile[], leadId?: string): GroupTask[] | null {
  const body = PLAN_FENCE.exec(text)?.[1];
  if (!body) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return null;
  }
  return validateGroupTasks(raw, roster, leadId);
}

/** Both a fenced crew plan and a tool-free scheduling decision must pass the same checks. */
export function validateGroupTasks(raw: unknown, roster: readonly EmployeeProfile[], leadId?: string): GroupTask[] | null {
  const items = raw && typeof raw === "object" && !Array.isArray(raw) && "tasks" in raw ? raw.tasks : raw;
  return validatePlan(items, roster, leadId, true).tasks ?? null;
}

/** Replace the plan block with a compact, language-neutral list everyone can read. */
export function renderTaskPlan(text: string, tasks: readonly GroupTask[], roster: readonly EmployeeProfile[]): string {
  const name = (id: string) => roster.find((m) => m.id === id)?.displayName ?? id;
  const list = tasks.map((t) => [
    `- **${t.id}** ${t.title} → @${name(t.assigneeId)}`,
    t.dependsOn.length ? ` ⟵ ${t.dependsOn.join(", ")}` : "",
    t.outputs.length ? ` · ${t.outputs.map((o) => `\`${o.replaceAll("`", "'")}\``).join(", ")}` : "",
  ].join("")).join("\n");
  return text.match(PLAN_FENCE) ? text.replace(PLAN_FENCE, list).trim() : `${text.trim()}\n\n${list}`;
}

export type OutputCheck = (path: string) => Promise<"present" | "missing" | "unverified">;

/** Keep metadata local to the batch. Never inspect the target of an escaping symlink. */
async function outputState(project: string | undefined, path: string, exact = false) {
  if (!project) return "unverified";
  const root = resolve(project);
  const target = resolve(root, path);
  const outside = (rel: string) => rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  if (outside(relative(root, target))) return "unverified";
  try {
    const [base, file] = await Promise.all([realpath(root), realpath(target)]);
    if (outside(relative(base, file)) || (exact && (base !== root || file !== target))) return "unverified";
    const info = await stat(file, { bigint: true });
    if (info.isDirectory()) return "directory";
    if (!info.isFile() || !info.size) return "missing";
    return { version: `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}` };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unverified";
  }
}

export function projectOutputCheck(project: string | undefined): OutputCheck {
  return async path => {
    const state = await outputState(project, path);
    return state === "missing" || state === "unverified" ? state : "present";
  };
}

/** Production must change the file. A read-only goal review must find the
 * same non-empty file before and after the review, including on Continue. */
export async function productionOutputCheck(project: string | undefined, tasks: readonly GroupTask[]): Promise<OutputCheck> {
  const goal = tasks.at(-1)?.goalReview === true;
  const reviewing = goal && tasks.at(-1)?.status === "running";
  const paths = tasks.flatMap(t => t.status === (reviewing ? "done" : "running") && t.kind !== "review" ? t.outputs : []);
  const prior = new Map(await Promise.all(paths.map(async path => [path, await outputState(project, path, goal)] as const)));
  return async path => {
    const before = prior.get(path);
    if (!before || before === "unverified") return "unverified";
    const after = await outputState(project, path, goal);
    if (after === "unverified") return "unverified";
    if (typeof after !== "object") return "missing";
    const unchanged = typeof before === "object" && before.version === after.version;
    const valid = reviewing ? unchanged : !unchanged;
    return valid ? "present" : "missing";
  };
}

const copy = (task: GroupTask): GroupTask => ({
  ...task, dependsOn: [...task.dependsOn], outputs: [...task.outputs],
  ...(task.missingOutputs ? { missingOutputs: [...task.missingOutputs] } : {}),
});

export class GroupTaskBoard {
  private readonly tasks: GroupTask[];
  private readonly lead: EmployeeProfile;
  private readonly roster: readonly EmployeeProfile[];
  /** Owner → task scheduled in the batch being run. */
  private planned = new Map<string, string>();
  private reviewed = false;
  private readonly outcomes = new Map<string, NonNullable<GroupTask["reviewOutcome"]>>();

  hasFinalReview() { return terminalReview(this.tasks, this.lead.id); }

  get isGoal() { return this.tasks.at(-1)?.goalReview === true; }

  /** Capture the machine-readable footer only for a scheduled reviewer, never for a peer in the same batch. */
  reviewText(owner: string) {
    const task = this.task(this.planned.get(owner) ?? "");
    if (task?.kind !== "review") return;
    return (text: string, settled: boolean) => {
      if (settled) this.outcomes.set(owner, reviewOutcome(text));
      return text.replace(/(?:^|\r?\n)REVIEW:[^\n]*\s*$/u, "").trimEnd();
    };
  }
  private readonly missingThisBatch = new Set<string>();

  constructor(tasks: readonly GroupTask[], lead: EmployeeProfile, roster: readonly EmployeeProfile[]) {
    this.tasks = tasks.map(copy);
    this.lead = lead;
    this.roster = roster;
  }

  /** Rebuild a stopped board; null when an owner left the group or became unavailable. */
  static restore(tasks: readonly GroupTask[], lead: EmployeeProfile, roster: readonly EmployeeProfile[]): GroupTaskBoard | null {
    if (!restorablePlan(tasks, lead, roster)) return null;
    return new GroupTaskBoard(tasks, lead, roster);
  }

  /** Lead brief, at most one batch per task, the review and one spare round for a continuation. */
  get maxRounds(): number {
    return this.tasks.length + 3;
  }

  snapshot(): GroupTask[] {
    return this.tasks.map(copy);
  }

  justFailed(id: string): boolean { return this.missingThisBatch.has(id); }

  /** Only the missing, untouched task may be repaired. Re-evaluate its blocked descendants, not completed siblings. */
  repair(id: string, ownerId: string): boolean {
    const task = this.task(id);
    const owner = this.roster.find(m => m.id === ownerId && m.id !== this.lead.id && m.enabled !== false);
    if (!this.justFailed(id) || !owner || !task || task.status !== "failed" || task.note !== "missingOutput" ||
        task.missingOutputs?.length !== task.outputs.length || !taskFitsJob(owner, task.title, task.outputs)) return false;
    this.missingThisBatch.delete(id);
    task.assigneeId = owner.id;
    task.status = "pending";
    delete task.note;
    delete task.missingOutputs;
    for (const downstream of this.tasks) {
      if (downstream.note !== "upstream") continue;
      downstream.status = "pending";
      delete downstream.note;
    }
    this.propagateBlocks();
    return true;
  }

  /** Members the plan still involves: the coordinator and owners of work not blocked upstream. */
  involves(id: string): boolean {
    return id === this.lead.id || this.tasks.some((t) => t.assigneeId === id && t.note !== "upstream");
  }

  private task(id: string): GroupTask | undefined {
    return this.tasks.find((t) => t.id === id);
  }

  private name(id: string): string {
    return this.roster.find((m) => m.id === id)?.displayName ?? id;
  }

  /** A pending task whose input failed or is blocked cannot start. */
  private propagateBlocks(): void {
    for (let changed = true; changed;) {
      changed = false;
      for (const task of this.tasks) {
        if (task.status !== "pending") continue;
        if (task.dependsOn.some(d => ["failed", "blocked"].includes(this.task(d)?.status ?? "") || this.task(d)?.note === "unverified")) {
          task.status = "blocked";
          task.note = "upstream";
          changed = true;
        }
      }
    }
  }

  /**
   * Plan the next batch: up to three ready tasks with distinct owners, in plan
   * order. With nothing left to run, the coordinator reviews the board once;
   * after that the request is finished.
   */
  plan(remainingTurns: number): GroupRoundPlan {
    // Nothing runs between rounds: a task planned but never started is ready again.
    for (const task of this.tasks) if (task.status === "running") task.status = "pending";
    this.propagateBlocks();
    const width = Math.max(0, Math.min(MAX_GROUP_PARALLEL_SPEAKERS, remainingTurns));
    const batch: GroupTask[] = [];
    for (const task of this.tasks) {
      if (batch.length >= width) break;
      if (task.status !== "pending" || batch.some((b) => b.assigneeId === task.assigneeId)) continue;
      if (task.dependsOn.every(d => this.task(d)?.status === "done" && !this.task(d)?.note)) batch.push(task);
    }
    this.planned = new Map(batch.map((t) => [t.assigneeId, t.id]));
    this.outcomes.clear();
    if (batch.length) {
      for (const task of batch) task.status = "running";
      return {
        speakers: batch.flatMap((t) => this.roster.filter((m) => m.id === t.assigneeId)),
        routeKind: "handoff", parallel: batch.length > 1, doneAfterRound: !!batch[0].goalReview,
        reviewerIds: batch.filter(t => t.kind === "review").map(t => t.assigneeId),
        instruction: "Complete your assigned task from the coordinator's board.",
        instructions: Object.fromEntries(batch.map((t) => [t.assigneeId, this.taskInstruction(t)])),
      };
    }
    if (this.isGoal || this.reviewed || !width || this.hasFinalReview()) return { speakers: [], routeKind: "handoff", parallel: false, doneAfterRound: true };
    this.reviewed = true;
    return { speakers: [this.lead], routeKind: "summary", parallel: false, doneAfterRound: true, instruction: this.reviewInstruction() };
  }

  /** Settle the batch from its replies: done only when every declared output exists. */
  async settle(results: readonly (UiMessage | null)[], awaiting: readonly string[], check: OutputCheck): Promise<void> {
    this.missingThisBatch.clear();
    for (const [owner, id] of this.planned) {
      const task = this.task(id);
      const reply = results.find((m) => m?.senderEmployeeId === owner);
      if (!task) continue;
      const mark = (status: GroupTask["status"], note?: GroupTask["note"], missingOutputs?: string[]) => {
        task.status = status;
        if (note) task.note = note;
        else delete task.note;
        if (missingOutputs?.length) task.missingOutputs = missingOutputs;
        else delete task.missingOutputs;
      };
      if (!reply || reply.status === "aborted" || reply.status === "streaming") mark("pending");
      else if (reply.status === "error") mark("failed", "failed");
      else if (awaiting.includes(owner)) mark("blocked", "awaitingUser");
      else if (task.kind === "review") {
        const verdict = this.outcomes.get(owner) ?? reviewOutcome(reply.content);
        const verified = !task.goalReview || await this.verifyGoalFiles(check);
        task.reviewOutcome = verified ? verdict : "blocked";
        if (verified && reviewCanPass(this.tasks, task.id, verdict)) mark("done");
        else mark("blocked", "failed");
      } else {
        const checks = await Promise.all(task.outputs.map((path) => check(path)));
        const missing = task.outputs.filter((_, i) => checks[i] === "missing");
        if (missing.length) {
          mark("failed", "missingOutput", missing);
          this.missingThisBatch.add(id);
        } else if (checks.includes("unverified")) mark(this.isGoal ? "failed" : "done", "unverified");
        else mark("done");
      }
    }
    this.planned.clear();
    this.outcomes.clear();
    this.propagateBlocks();
  }

  private async verifyGoalFiles(check: OutputCheck) {
    const work = this.tasks.filter(task => task.kind !== "review" && task.outputs.length);
    await Promise.all(work.map(async task => {
      const checks = await Promise.all(task.outputs.map(path => check(path)));
      const missing = task.outputs.filter((_, i) => checks[i] !== "present");
      if (!missing.length) return;
      task.status = "failed";
      task.note = checks.includes("unverified") ? "unverified" : "missingOutput";
      task.missingOutputs = missing;
    }));
    return work.every(task => task.status === "done" && !task.note);
  }

  private taskInstruction(task: GroupTask): string {
    const inputs = task.dependsOn.map((d) => `${d} (${this.name(this.task(d)?.assigneeId ?? "")})`);
    const files = task.dependsOn.flatMap(id => this.task(id)?.outputs ?? []);
    return [
      `You own task ${task.id} on the coordinator's board: ${task.title}.`,
      task.kind === "review" ? REVIEW_INSTRUCTION : "",
      task.goalReview ? "Your reply is the final delivery. Synthesize the actual contributions in the user's language, check them against the original goal and cite verified outputs. If anything is missing, say what remains and do not approve." : "",
      task.goalReview && files.length ? `Review these relative file paths with permitted read-only tools before approval: ${JSON.stringify(files)}.` : "",
      task.dependsOn.some(id => this.task(id)?.reviewOutcome === "changes_requested")
        ? "Address the review findings before delivery. Internal review is not permission to publish, pay or repeat an earlier operation." : "",
      inputs.length ? `Its inputs are done: ${inputs.join(", ")}. Build on their actual replies and files above.` : "",
      task.outputs.length
        ? `Produce exactly these outputs: ${task.outputs.join(", ")}. Write them relative to this session's working directory. Dependent tasks start only after they exist.`
        : "",
      this.isGoal && task.outputs.some(path => /\.(?:html?|svg)$/iu.test(path))
        ? "Write HTML and SVG directly as text. Embed requested inline SVG in the HTML page. Do not call paid media tools for markup." : "",
      "Do only this task now, with the available tools. Report exact paths, assumptions and blockers. If an input is missing, say so instead of pretending.",
    ].filter(Boolean).join(" ");
  }

  private reviewInstruction(): string {
    const lines = this.tasks.map((t) => `- ${t.id} [${t.status}${t.note ? `: ${t.note}` : ""}] ${t.title} (${this.name(t.assigneeId)})` +
      (t.missingOutputs?.length ? ` missing: ${t.missingOutputs.join(", ")}` : ""));
    return [
      "As coordinator, reconcile the task board with the requested deliverable. Separate completed work from failed or blocked tasks, say what each one needs, and never claim a file exists without evidence; use tools to check.",
      "Task board:",
      ...lines,
    ].join("\n");
  }
}

/** Settle one round into the board and keep only involved members as intended recipients. */
export async function settleTaskBoard(board: GroupTaskBoard, params: {
  results: readonly (UiMessage | null)[];
  awaiting: readonly string[];
  projectPath?: string;
  intended: Set<string>;
  check?: OutputCheck;
}): Promise<{ tasks: GroupTask[]; maxRounds: number }> {
  await board.settle(params.results, params.awaiting, params.check ?? projectOutputCheck(params.projectPath));
  for (const id of params.intended) if (!board.involves(id)) params.intended.delete(id);
  return { tasks: board.snapshot(), maxRounds: board.maxRounds };
}
