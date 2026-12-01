import { createHash } from "node:crypto";

// A diagnosis needs the tool result immediately before a failure even when the
// conversation is long. Keep original indices and counts when retaining a tail.
const MAX_MESSAGES = 64;
const MAX_PARTS = 8;
const MAX_CALLS = 8;
const MAX_TEXT_BYTES_TO_HASH = 2 * 1024 * 1024;
const MAX_RECEIPT_CHARS = 4096;

const roles = new Set(["system", "developer", "user", "assistant", "tool"]);
const textTypes = new Set(["text", "input_text", "output_text"]);
const mediaTypes = new Set(["image", "image_url", "input_image", "input_audio", "file", "input_file"]);
const knownTools = new Set([
  "Bash", "Read", "Write", "Edit", "Glob", "Grep", "Skill", "ToolSearch",
  "Task", "TaskList", "TaskStop", "TaskWait", "TaskSend", "EnterPlanMode",
  "EnterGoalMode", "TodoWrite", "BrowserPreview",
]);

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

// Identifiers are supplied by the model or extensions. A digest still pairs a
// call with its result even if a credential, path, or arbitrary text was used.
function callKey(value: unknown) {
  return typeof value === "string" && value.length > 0 && value.length <= 256
    ? sha256(value) : undefined;
}

function toolName(value: unknown) {
  if (typeof value !== "string") return "other";
  const core = value.startsWith("mcp__starai__") ? value.slice("mcp__starai__".length) : value;
  return knownTools.has(core) ? value : "other";
}

function summarizePart(value: unknown, role: unknown, budget: { bytesLeft: number }) {
  const block = object(value);
  const type = typeof value === "string" ? "text" : block.type;
  if (typeof type !== "string") return { type: "other" };
  if (mediaTypes.has(type)) return { type };
  if (!textTypes.has(type)) return { type: "other" };

  const text = typeof value === "string" ? value : block.text;
  // Only user and tool text can be joined to the transcript by fingerprint.
  // Assistant, system, developer and opaque extension blocks carry no content.
  if (typeof text !== "string" || (role !== "user" && role !== "tool")) return { type };
  if (/^\s*data:[^,\s]{1,128};base64,/i.test(text)) return { type: "media" };
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > budget.bytesLeft) return { type, bytes };
  budget.bytesLeft -= bytes;
  return { type, bytes, sha256: sha256(text) };
}

function todoCounts(content: unknown) {
  const block = Array.isArray(content) && content.length === 1 ? object(content[0]) : undefined;
  const text = block?.type === "text" ? block.text : content;
  if (typeof text !== "string" || text.length > MAX_RECEIPT_CHARS) return undefined;
  try {
    const raw = object(JSON.parse(text));
    const { total, completed, inProgress, cancelled } = object(raw.summary);
    if (![total, completed, inProgress, cancelled].every(n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)) {
      return undefined;
    }
    return { total, completed, inProgress, cancelled };
  } catch {
    return undefined;
  }
}

/** Project a prepared managed chat body into bounded, local-only diagnostics. */
export function summarizeStarAiRequest(body: Record<string, unknown>) {
  const source = Array.isArray(body.messages) ? body.messages : [];
  const first = Math.max(0, source.length - MAX_MESSAGES);
  const retained = source.slice(first).map(object);
  const budget = { bytesLeft: MAX_TEXT_BYTES_TO_HASH };
  // Spend the request-wide text hash budget on the newest messages first.
  // Restore chronological order before matching each tool call to its result.
  const contents = retained.slice().reverse().map(message => {
    const content = message.content;
    const parts = Array.isArray(content) ? content : (typeof content === "string" ? [content] : []);
    return { partCount: parts.length, parts: parts.slice(0, MAX_PARTS).map(part => summarizePart(part, message.role, budget)) };
  }).reverse();
  const todoCalls = new Set<string>();
  const messages = retained.map((message, offset) => {
    const role = typeof message.role === "string" && roles.has(message.role) ? message.role : "other";
    const content = message.content;
    const calls = role === "assistant" && Array.isArray(message.tool_calls) ? message.tool_calls : [];
    const toolCalls = calls.slice(0, MAX_CALLS).map(value => {
      const call = object(value);
      const name = toolName(object(call.function).name);
      const id = callKey(call.id);
      if (id && (name === "TodoWrite" || name === "mcp__starai__TodoWrite")) todoCalls.add(id);
      return { name, idSha256: id };
    });
    const toolCallId = role === "tool" ? callKey(message.tool_call_id) : undefined;
    const todoSummary = toolCallId && todoCalls.has(toolCallId) ? todoCounts(content) : undefined;
    return {
      index: first + offset, role, ...contents[offset],
      ...(calls.length && { toolCallCount: calls.length, toolCalls }),
      ...(role === "tool" && {
        toolCallIdSha256: toolCallId, ...(message.name !== undefined && { name: toolName(message.name) }),
      }),
      ...(todoSummary && { todoSummary }),
    };
  });
  return { stream: body.stream === true, messageCount: source.length, toolCount: Array.isArray(body.tools) ? body.tools.length : 0, messages };
}
