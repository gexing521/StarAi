import type { GroupTask } from "@pi-desktop/shared";

// A legacy plan may omit kind. Only a clear review of prior work may be narrowed to read-only.
const reviewTitle = /^(?:审看|审片|审核|复核|核验|验收|评审|审查|審看|審核|複核|驗收|review\b|verify\b|inspect\b|validate\b|audit\b)/iu;
const production = /(?:运行|执行|编写|写入|改写|重新渲染|制作|生成|发布|上传|支付|导出(?:视频|成片|文件)|修改(?:代码|文件|脚本)|\b(?:run|execute|write|rewrite|edit|render|generate|publish|upload|pay|implement|export)\b)/iu;

export function isReviewTitle(title: string) {
  return reviewTitle.test(title) && !production.test(title);
}

export function canReview(title: string) {
  return !production.test(title);
}

export function reviewOutcome(text: string): NonNullable<GroupTask["reviewOutcome"]> {
  const lines = text.trim().split(/\r?\n/u);
  const verdict = /^REVIEW: (approved|changes_requested|blocked)$/u.exec(lines.at(-1) ?? "")?.[1];
  if (lines.length < 2 || !lines.slice(0, -1).join("").trim() || lines.slice(0, -1).some(line => /^REVIEW:/u.test(line))) return "blocked";
  return verdict === "approved" || verdict === "changes_requested" ? verdict : "blocked";
}

/** Only a scheduled correction, not an unconditional export, can consume a request for changes. */
function acceptsChanges(task: GroupTask) {
  return task.kind !== "review" && /(?:修[复改正订补補]|返修|调整|改进|整改|\b(?:fix|repair|revise|correct|adjust|update|address|incorporate|apply)\b)/iu.test(task.title);
}

/** Apply the same gate during settlement and restoration, including all immediate consumers. */
export function reviewCanPass(tasks: readonly GroupTask[], id: string, verdict: GroupTask["reviewOutcome"]) {
  if (verdict === "approved") return true;
  const consumers = tasks.filter(t => t.dependsOn.includes(id));
  return verdict === "changes_requested" && consumers.length > 0 && consumers.every(acceptsChanges);
}

export function terminalReview(tasks: readonly GroupTask[], leadId: string) {
  const last = tasks.find(t => t.assigneeId === leadId && t.kind === "review" && t.reviewOutcome === "approved" &&
    !tasks.some(other => other.dependsOn.includes(t.id)));
  if (!last || !tasks.every(t => t.status === "done" && !t.note)) return false;
  const inputs = new Set(last.dependsOn);
  for (const id of inputs) for (const dep of tasks.find(t => t.id === id)?.dependsOn ?? []) inputs.add(dep);
  return inputs.size === tasks.length - 1;
}

export const REVIEW_INSTRUCTION = "Read-only internal review. Check the actual inputs; describe evidence, gaps and necessary fixes. Do not produce files, run commands or infer user authorization. End with exactly one separate line: REVIEW: approved, REVIEW: changes_requested, or REVIEW: blocked. Use blocked if evidence is insufficient.";
