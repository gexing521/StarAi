import { linkedOutputs } from "@pi-desktop/shared";
import type { ClassifiedAgentError } from "./agent-errors.js";

export const PROGRESS_TURN_NUDGE = [
  "<progress_only_recovery>",
  "Your last message announced next steps but contained no tool call, so the autonomous run would have stopped mid-task.",
  "Continue the approved plan now: either call the tools for the work you just described, or write the final self-contained completion report.",
  "Do not announce intent without a tool call in the same message.",
  "</progress_only_recovery>",
].join("\n");

export const AGENT_PROGRESS_TURN_NUDGE = [
  "<progress_only_recovery>",
  "Your last message announced next steps without calling a tool, so this turn would have stopped mid-task.",
  "Continue the task now: call the tools needed for the work you just described, or if the task is already finished or blocked, give a clear final response.",
  "Do not announce an action without calling the tool in the same message.",
  "</progress_only_recovery>",
].join("\n");

export const FILE_DELIVERY_NUDGE = [
  "<file_delivery_recovery>",
  "No file-producing tool ran in this turn. A virtual link is not a delivered file. Follow the original request and its restrictions.",
  "If a new file was requested and permitted, use the appropriate tool, verify the result, then cite its real path. Never invent an output mount or version. Do not repeat paid or destructive actions.",
  "If creation is not allowed or possible, say so without claiming delivery or linking to a nonexistent file.",
  "</file_delivery_recovery>",
].join("\n");

// Only classify explicit creation requests. Never turn a model-supplied path
// into a write or use the model's answer as a new user instruction.
export function requestsFileCreation(text: string): boolean {
  if (/(?:不要|禁止|无需|不用)\s*(?:创建|生成|写入|保存)|\b(?:do not|don't|never)\s+(?:create|write|save|generate)\b/i.test(text)) return false;
  return /(?:创建|生成|制作|做[一份个张]|写[一份个]|导出|保存|\b(?:create|generate|make|write|export|save)\b)/iu.test(text);
}

export function unwrittenOutput(text: string): ClassifiedAgentError | undefined {
  if (!linkedOutputs(text).length) return;
  return {
    code: "NOT_FOUND",
    message: "The model returned a virtual link without creating a file. Retry the file creation request.",
    retriable: true,
    details: { kind: "unwritten-output" },
  };
}
