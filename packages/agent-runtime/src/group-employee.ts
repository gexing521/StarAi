import { validateToolArguments, type Context, type Message, type Tool, type ToolCall, type ToolResultMessage } from "@earendil-works/pi-ai";
import { addUsage, groupTextCost, type MessageUsage, type ThinkingLevel } from "@pi-desktop/shared";
import { Type } from "typebox";
import { assistantContent } from "./agent-messages.js";
import { imageGenerationParameters } from "./image-generation/tool.js";
import { videoGenerationParameters, videoGenerationDescription } from "./video-generation/tool.js";
import { audioGenerationParameters, audioGenerationDescription } from "./audio-generation/tool.js";
import { requestCompletion, type OneShotCompleteOptions } from "./one-shot-complete.js";
import type { RuntimeProviderConfig } from "./provider-binding.js";

const path = Type.String({ minLength: 1, maxLength: 4096 });
const limit = Type.Optional(Type.Integer({ minimum: 1 }));
const optional = Type.Optional(Type.String());
const catalog: Tool[] = [
  { name: "Read", description: "Read a text file with line numbers, offset (zero based) and line limit. Not binary media.",
    parameters: Type.Object({ path, offset: Type.Optional(Type.Integer({ minimum: 0 })), limit }) },
  { name: "Glob", description: "Find files by glob under a directory.",
    parameters: Type.Object({ pattern: path, path: optional, limit }) },
  { name: "Grep", description: "Find text with a Rust regex; include is a filename glob.",
    parameters: Type.Object({ pattern: path, path: optional, include: optional, headLimit: limit, caseInsensitive: Type.Optional(Type.Boolean()) }) },
  { name: "Write", description: "Create or replace a file in the workspace. Read before overwriting.",
    parameters: Type.Object({ path, content: Type.String() }) },
  { name: "Edit", description: "Replace an exact, unique string in an existing text file.",
    parameters: Type.Object({ path, old_string: Type.String({ minLength: 1 }), new_string: Type.String() }) },
  { name: "Bash", description: "Run a foreground command with the session shell in the workspace. Timeout in seconds. Check exit status.",
    parameters: Type.Object({ command: Type.String({ minLength: 1 }), timeout: Type.Optional(Type.Integer({ minimum: 1, maximum: 600 })) }) },
  { name: "BrowserPreview", description: "Open an existing local page in the project or session scratch area for the user.", parameters: Type.Object({ path }) },
  { name: "GenerateImages", description: "Generate or edit requested images. Paid, up to ten outputs. Use returned local paths. Never retry automatically.",
    parameters: Type.Object(imageGenerationParameters) },
  { name: "GenerateVideo", description: videoGenerationDescription, parameters: Type.Object(videoGenerationParameters) },
  { name: "GenerateAudio", description: audioGenerationDescription, parameters: Type.Object(audioGenerationParameters) },
];

export function groupEmployeeTools(names: readonly string[]): Tool[] {
  return catalog.filter(t => names.includes(t.name));
}

export function groupRequestCost(context: Context): number {
  let cost = 64 + groupTextCost(context.systemPrompt ?? "");
  if (context.tools?.length) cost += groupTextCost(JSON.stringify(context.tools)) + 24 * context.tools.length;
  for (const message of context.messages) {
    cost += 16;
    if (typeof message.content === "string") cost += groupTextCost(message.content);
    else for (const block of message.content) {
      if (block.type === "image") cost += 2048;
      else if (block.type === "text" && message.role === "user") cost += groupTextCost(block.text);
      else cost += groupTextCost(JSON.stringify(block));
    }
    if (message.role === "toolResult") cost += groupTextCost(message.toolCallId + message.toolName);
  }
  return cost;
}

const MAX_CALLS = 16;
const MAX_ROUNDS = 8;
export type EmployeeToolReply = { text: string; isError: boolean };
type GroupOptions = OneShotCompleteOptions & {
  signal: AbortSignal;
  inputBudget: number;
  execute: (name: string, args: Record<string, unknown>) => Promise<EmployeeToolReply>;
};

function checkedArgs(tool: Tool, call: ToolCall) {
  const args = call.arguments;
  if (!args || typeof args !== "object" || Array.isArray(args) ||
      !("properties" in tool.parameters) || !tool.parameters.properties) return;
  const fields = tool.parameters.properties;
  if (Object.keys(args).some(key => !Object.hasOwn(fields, key))) return;
  try { return validateToolArguments(tool, call); } catch { return; }
}

function overflow(): never {
  throw Object.assign(new Error("Employee exchange exceeds group budget"), { errorCode: "CONTEXT_TOO_LARGE" });
}

/** Keep complete call/result pairs. Only the active employee sees tool payloads.
 * Drop older exchanges before shortening the newest result, never the user input. */
export async function completeGroupEmployee(provider: RuntimeProviderConfig, base: Context, thinking: ThinkingLevel, options: GroupOptions) {
  const { signal, inputBudget } = options;
  const exchanges: Message[][] = [];
  const seen = new Set<string>();
  let usage: MessageUsage | undefined;
  let remaining = MAX_CALLS;
  const offered = groupEmployeeTools(base.tools?.map(t => t.name) ?? []);
  for (let round = 0; round <= MAX_ROUNDS; round++) {
    signal.throwIfAborted();
    const final = round === MAX_ROUNDS || remaining === 0;
    const tools = final ? [] : offered;
    const project = (): Context => ({ ...base, tools, messages: [...base.messages, ...exchanges.flat()] });
    while (exchanges.length > 1 && groupRequestCost(project()) > inputBudget) exchanges.shift();
    while (groupRequestCost(project()) > inputBudget) {
      let shortened = false;
      for (const message of exchanges[0] ?? []) {
        if (message.role !== "toolResult") continue;
        const block = message.content[0];
        if (block?.type !== "text" || block.text.length <= 16) continue;
        block.text = block.text.length < 128 ? "[truncated]" : block.text.slice(0, Math.floor(block.text.length / 2)) + "…[truncated]";
        shortened = true;
      }
      if (!shortened) overflow();
    }
    const response = await requestCompletion(provider, project(), thinking, {
      ...options, maxOutputTokens: Math.min(options.maxOutputTokens ?? 4096, 4096),
    });
    signal.throwIfAborted();
    usage = addUsage(usage, response.usage);
    const assistant = response.result;
    const calls = assistant.content.filter((part): part is ToolCall => part.type === "toolCall");
    if (!calls.length) {
      const text = assistantContent(assistant.content).text.trim();
      if (!text) throw Object.assign(new Error("Empty employee response"), { errorCode: "EMPTY_COMPLETION" });
      return { text, usage };
    }
    if (final || assistant.stopReason === "length" || calls.length > remaining ||
        calls.some(c => typeof c.id !== "string" || !c.id.trim() || c.id.length > 512 ||
          typeof c.name !== "string" || !c.name.trim() || c.name.length > 128)) throw new Error("Invalid group tool batch");
    remaining -= calls.length;
    const exchange: Message[] = [assistant];
    // Do not start an operation if even its shortest receipt cannot be returned.
    const minimum = calls.map((call): ToolResultMessage => ({
      role: "toolResult", toolCallId: call.id, toolName: call.name, isError: true, timestamp: 0,
      content: [{ type: "text", text: "[truncated]" }],
    }));
    if (groupRequestCost({ ...base, tools, messages: [...base.messages, assistant, ...minimum] }) > inputBudget) overflow();
    for (const call of calls) {
      signal.throwIfAborted();
      const tool = tools.find(t => t.name === call.name);
      const args = tool && checkedArgs(tool, call);
      const reply = !args || seen.has(call.id)
        ? { isError: true, text: "Unavailable tool, invalid parameters or duplicate call id. No action taken." }
        : await options.execute(call.name, args);
      seen.add(call.id);
      signal.throwIfAborted();
      const text = reply.text.length > 8000 ? reply.text.slice(0, 8000) + "…[truncated]" : reply.text;
      const result: ToolResultMessage = { role: "toolResult", toolCallId: call.id, toolName: call.name,
        content: [{ type: "text", text }], isError: reply.isError, timestamp: Date.now() };
      exchange.push(result);
    }
    exchanges.push(exchange);
  }
  throw new Error("Employee tool round limit reached");
}
