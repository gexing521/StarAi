import { linkedOutputs } from "@pi-desktop/shared";
import type { ClassifiedAgentError } from "./agent-errors.js";
import { assistantContent } from "./agent-messages.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasToolCallBlock(message: unknown): boolean {
  const content = isRecord(message) ? message.content : undefined;
  return (
    Array.isArray(content) &&
    content.some((part) => isRecord(part) && part.type === "toolCall")
  );
}

const PROGRESS_FORWARD_INTENT_PATTERNS = [
  /\b(?:about to|going to|will|next|then|still(?: need| have to)?|remaining|left to|working on|writing|reading|updating|implementing|checking|running|creating|fixing|reviewing|proceed(?:ing)?|continu(?:e|ing)|starting|moving on)\b/i,
  /(?:接下来|下一步|还需要|仍需|剩下|正在|将要|将会|我会|会按|准备|继续|开始)/i,
];
const PROGRESS_TERMINAL_LEAD =
  /^(?:done|all done|complete(?:d)?|finished|implemented|resolved|verified|successful(?:ly)?|the (?:approved )?(?:plan|goal) is complete)\b/i;

const AGENT_PROGRESS_MAX_CHARS = 320;
const AGENT_PROGRESS_STRUCTURED_REPLY_PATTERN =
  /```|^\s*#{1,6}\s|\n\s*(?:[-*•]|\d+[.)、])\s/m;
const AGENT_PROGRESS_REPORT_OR_COMPLETION_PATTERN =
  /(?:如下|以下是|下面是|来看看|总结|即可|建议你|你可以|已完成(?:全部)?(?:修改|修复|更新|创建|生成|重写|实现|部署)|^(?:已修复|已更新|已创建|已生成|已搞定|全部完成|修改完成|修复完成|done|all done|complete(?:d)?|finished|implemented|resolved|verified)\b)/i;
const AGENT_PROGRESS_USER_HANDOFF_PATTERN =
  /[?？]|(?:如果你需要|如需|需要我|要不要|是否需要|请确认|请告诉我|可以告诉我|随时告诉我|你希望|你想先|\blet me know if\b|\bwould you like\b|\bdo you want\b|\bshould i\b|\bwant me to\b|\bplease confirm\b|\bif you(?:'d| would)?\s+(?:like|want)\b)/i;
const AGENT_PROGRESS_FORWARD_INTENT_PATTERNS = [
  /\b(?:i(?:'m| am)\s+(?:going to|about to|now\s+)?(?:writing|reading|updating|implementing|checking|running|creating|fixing|reviewing|editing|building|generating|working on|moving on|continuing|starting)|i(?:'ll| will)\s+(?:now\s+)?(?:write|read|update|implement|check|run|create|fix|review|edit|build|generate|proceed|continue|start|move on)|let me\s+(?:now\s+)?(?:write|read|update|implement|check|run|create|fix|review|edit|build|generate|continue)|(?:^|[.!]\s*)(?:now|next),\s*i(?:'ll| will|'m going to|'m)\s+|(?:^|[.!]\s*)(?:now|next):\s*(?:writing|updating|implementing|creating|editing|fixing|checking|running))/i,
  /(?:^|[，。；\n])\s*(?:接下来|下一步|随后|马上)(?:我)?(?:会|将|将会|来|去|开始|继续|保留|修改|更新|创建|生成|编写|重写|检查|验证|处理|推进|实现|绘制|重绘)|(?:^|[，。；\n])\s*我(?:会|将|将会|准备|正在|先)(?:用|按|把|对|给|去|来|开始|继续|修改|更新|创建|生成|编写|重写|检查|核对|验证|处理|实现|绘制|重绘)/i,
];

function hasProgressForwardIntent(text: string): boolean {
  return PROGRESS_FORWARD_INTENT_PATTERNS.some((pattern) => pattern.test(text));
}

/** Clearly forward-looking visible assistant text without a toolCall. */
export function isProgressOnlyAssistantTurn(message: unknown): boolean {
  if (!isRecord(message) || message.role !== "assistant") return false;
  if (hasToolCallBlock(message)) return false;
  const content = assistantContent(message.content);
  const text = content.text.trim();
  if (!text && content.transcript?.text.trim()) return true;
  if (content.hasFinalAnswer || !text || !hasProgressForwardIntent(text)) return false;
  if (!PROGRESS_TERMINAL_LEAD.test(text)) return true;
  return hasProgressForwardIntent(text.replace(PROGRESS_TERMINAL_LEAD, ""));
}

/** High-precision mid-turn progress detector for normal Agent turns. */
export function isAgentProgressOnlyAssistantTurn(
  message: unknown,
  turnExecutedTools: boolean,
): boolean {
  if (!isRecord(message) || message.role !== "assistant") return false;
  if (hasToolCallBlock(message)) return false;
  const content = assistantContent(message.content);
  const text = content.text.trim();
  if (!text && content.transcript?.text.trim()) return true;
  if (!turnExecutedTools || content.hasFinalAnswer || !text) return false;
  if (
    text.length > AGENT_PROGRESS_MAX_CHARS ||
    AGENT_PROGRESS_STRUCTURED_REPLY_PATTERN.test(text) ||
    AGENT_PROGRESS_REPORT_OR_COMPLETION_PATTERN.test(text) ||
    AGENT_PROGRESS_USER_HANDOFF_PATTERN.test(text)
  ) {
    return false;
  }
  return AGENT_PROGRESS_FORWARD_INTENT_PATTERNS.some((pattern) =>
    pattern.test(text),
  );
}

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
