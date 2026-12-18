import { createHash } from "node:crypto";
import { validateToolArguments, type Context, type Message, type Tool, type ToolCall, type ToolResultMessage } from "@earendil-works/pi-ai";
import { addUsage, groupTextCost, type MessageUsage, type ThinkingLevel } from "@pi-desktop/shared";
import { Type } from "typebox";
import { assistantContent } from "./agent-messages.js";
import { imageGenerationParameters } from "./image-generation/tool.js";
import { videoGenerationParameters, videoGenerationDescription } from "./video-generation/tool.js";
import { audioGenerationParameters, audioGenerationDescription } from "./audio-generation/tool.js";
import { requestCompletion, type OneShotCompleteOptions } from "./one-shot-complete.js";
import type { RuntimeProviderConfig } from "./provider-binding.js";
import { joinSummaries } from "./public-summary.js";
import { automaticCompactionThresholdFor, contextBudgetLimitsFor } from "./context-budget.js";
import { effectiveModelContextWindow } from "./output-cap.js";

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

/** Use the same headroom and trigger as a session on this resolved model. */
export function groupContextLimits(provider: RuntimeProviderConfig, ceiling?: number) {
  const model = provider.modelConfig;
  const limits = contextBudgetLimitsFor({
    contextWindow: model ? effectiveModelContextWindow({ contextWindow: model.contextWindow,
      catalogContextWindow: model.catalogContextWindow, maxTokens: model.maxTokens }) : undefined,
    maxTokens: model?.maxTokens,
  });
  const inputBudget = Math.min(ceiling ?? Infinity, limits.hardLimit - 1);
  const compactAt = automaticCompactionThresholdFor({ hardLimit: inputBudget + 1 });
  return { inputBudget, compactAt, keepRecent: Math.min(limits.keepRecentTokens, Math.floor(inputBudget / 2)) };
}

// requestCompletion also clamps this to the configured model limit and the
// actual window left after projecting the request, including tool schemas.
function outputBudget(thinking: ThinkingLevel, ceiling?: number) {
  const target = thinking === "xhigh" || thinking === "max" ? 32768 : thinking === "high" ? 16384 : 8192;
  return Math.min(ceiling ?? target, target);
}

const RECOVERY_NOTE = "\nThe last model response was interrupted or too large. Its calls were not run. " +
  "Keep earlier receipts. Never repeat prior actions. Return a concise answer or one smaller operation at a time.";
export type EmployeeToolReply = {
  text: string;
  isError: boolean;
  /** A local policy decision, never provider or raw tool output. End without another call. */
  finishTurn?: boolean;
};
type GroupOptions = OneShotCompleteOptions & {
  signal: AbortSignal;
  inputBudget: number;
  compactHistory?: () => Context;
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

function groupError(errorCode: string, message: string): never {
  throw Object.assign(new Error(message), { errorCode });
}

function interrupted(error: unknown) {
  if (!(error instanceof Error) || !("errorCode" in error)) return false;
  return error.errorCode === "STREAM_FAILED" || error.errorCode === "NETWORK_ERROR" || error.errorCode === "TIMEOUT";
}

/** Only the active employee sees tool payloads. Compact whole exchanges into
 * local status counts, retaining recent pairs, the task and replay guards. */
export async function completeGroupEmployee(provider: RuntimeProviderConfig, base: Context, thinking: ThinkingLevel, options: GroupOptions) {
  const { signal } = options;
  const { inputBudget, compactAt, keepRecent } = groupContextLimits(provider, options.inputBudget);
  let compactHistory = options.compactHistory;
  const shrinkHistory = () => {
    if (!compactHistory) return;
    const compact = compactHistory();
    compactHistory = undefined;
    if (groupRequestCost(compact) < groupRequestCost(base)) base = compact;
  };
  const exchanges: Message[][] = [];
  let acceptedSummary = "";
  let currentSummary = "";
  const onThinking = options.onThinking && ((summary: string) => {
    currentSummary = joinSummaries(acceptedSummary, summary);
    options.onThinking?.(currentSummary);
  });
  const seen = new Set<string>();
  const mutations = new Set<string>();
  let usage: MessageUsage | undefined;
  const earlier = new Map<string, number>();
  let recovered = false;
  let recovering = false;
  const tools = groupEmployeeTools(base.tools?.map(t => t.name) ?? []);
  // Only retry a provider request, never restart this loop or replay an
  // executor. Share one recovery across the entire employee turn.
  const recover = (code: string) => {
    signal.throwIfAborted();
    if (groupRequestCost(base) + groupTextCost(RECOVERY_NOTE) > inputBudget) shrinkHistory();
    if (recovered || groupRequestCost(base) + groupTextCost(RECOVERY_NOTE) > inputBudget) {
      groupError(code, "Group response cannot be recovered within budget");
    }
    recovered = recovering = true;
    options.onText?.("");
    onThinking?.("");
  };
  for (;;) {
    signal.throwIfAborted();
    let checkpoint = "";
    const project = (): Context => ({ ...base, tools, messages: [...base.messages, ...exchanges.flat()],
      systemPrompt: (base.systemPrompt ?? "") + (recovering ? RECOVERY_NOTE : "") + checkpoint,
    });
    if (exchanges.length && groupRequestCost(project()) >= compactAt) {
      shrinkHistory();
      if (exchanges.length > 1 && groupRequestCost(project()) >= compactAt) {
        let start = exchanges.length - 1;
        let tailCost = groupRequestCost({ messages: exchanges[start] });
        while (start > 0) {
          const cost = groupRequestCost({ messages: exchanges[start - 1] });
          if (tailCost + cost > keepRecent) break;
          tailCost += cost;
          start--;
        }
        for (const exchange of exchanges.splice(0, start)) remember(exchange);
      }
    }
    while (exchanges.length > 1 && groupRequestCost(project()) > inputBudget) remember(exchanges.shift()!);
    if (earlier.size) {
      checkpoint = `\n[Earlier tool activity; verify results, do not replay] ${JSON.stringify(Object.fromEntries(earlier))}`;
      if (groupRequestCost(project()) > inputBudget) checkpoint = "";
    }
    while (groupRequestCost(project()) > inputBudget) {
      let shortened = false;
      for (const message of exchanges[0] ?? []) {
        if (message.role !== "toolResult") continue;
        const block = message.content[0];
        if (block?.type !== "text" || block.text.length <= 16) continue;
        block.text = block.text.length < 128 ? "[truncated]" : block.text.slice(0, Math.floor(block.text.length / 2)) + "…[truncated]";
        shortened = true;
      }
      if (!shortened) groupError("GROUP_TOOL_CONTEXT", "Employee exchange exceeds group budget");
    }
    let response;
    let observed: MessageUsage | undefined;
    try {
      response = await requestCompletion(provider, project(), thinking, {
        ...options, onThinking, maxOutputTokens: outputBudget(thinking, options.maxOutputTokens),
        onUsage: attempt => {
          observed = addUsage(observed, attempt);
          options.onUsage?.(attempt);
        },
      });
    } catch (error) {
      signal.throwIfAborted();
      // Before dispatch, the caller owns retries. Afterwards it cannot safely
      // restart the employee, so use the last in-memory checkpoint instead.
      if (!exchanges.length || recovered || !interrupted(error)) throw error;
      usage = addUsage(usage, observed);
      recover("GROUP_INTERRUPTED");
      continue;
    }
    signal.throwIfAborted();
    usage = addUsage(usage, response.usage);
    const assistant = response.result;
    if (assistant.stopReason === "length") {
      recover("GROUP_OUTPUT_LIMIT");
      continue;
    }
    const calls = assistant.content.filter((part): part is ToolCall => part.type === "toolCall");
    if (!calls.length) {
      const text = assistantContent(assistant.content).text.trim();
      if (!text) throw Object.assign(new Error("Empty employee response"), { errorCode: "EMPTY_COMPLETION" });
      return { text, usage };
    }
    if (calls.some(c => typeof c.id !== "string" || !c.id.trim() || c.id.length > 512 ||
        typeof c.name !== "string" || !c.name.trim() || c.name.length > 128)) {
      groupError("GROUP_INVALID_BATCH", "Invalid group tool batch");
    }
    const exchange: Message[] = [assistant];
    // Do not start an operation if even its shortest receipt cannot be returned.
    const minimum = calls.map((call): ToolResultMessage => ({
      role: "toolResult", toolCallId: call.id, toolName: call.name, isError: true, timestamp: 0,
      content: [{ type: "text", text: "[truncated]" }],
    }));
    const minimumCost = () => groupRequestCost({ ...base, tools, messages: [...base.messages, assistant, ...minimum] });
    if (compactHistory && minimumCost() >= compactAt) shrinkHistory();
    if (minimumCost() > inputBudget) {
      recover("GROUP_TOOL_CONTEXT");
      continue;
    }
    recovering = false;
    acceptedSummary = currentSummary.trim();
    for (const call of calls) {
      signal.throwIfAborted();
      const tool = tools.find(t => t.name === call.name);
      const args = tool && checkedArgs(tool, call);
      // A regenerated Write/Edit can have a fresh provider ID. Never retain
      // its payload in a second transcript or reapply it after recovery.
      const key = args && (call.name === "Write" || call.name === "Edit")
        ? createHash("sha256").update(call.name).update(JSON.stringify(args, Object.keys(args).sort())).digest("hex")
        : undefined;
      const reply = !args || seen.has(call.id)
        ? { isError: true, text: "Unavailable tool, invalid parameters or duplicate call id. No action taken." }
        : (recovered || earlier.size > 0) && key && mutations.has(key)
          ? { isError: true, text: "This change was already attempted. Verify the file instead of repeating the action." }
          : await options.execute(call.name, args);
      if (key && !seen.has(call.id)) mutations.add(key);
      seen.add(call.id);
      signal.throwIfAborted();
      if (reply.finishTurn) return { text: reply.text, usage };
      const text = reply.text.length > 8000 ? reply.text.slice(0, 8000) + "…[truncated]" : reply.text;
      const result: ToolResultMessage = { role: "toolResult", toolCallId: call.id, toolName: call.name,
        content: [{ type: "text", text }], isError: reply.isError, timestamp: Date.now() };
      exchange.push(result);
    }
    exchanges.push(exchange);
  }

  function remember(exchange: Message[]) {
    for (const message of exchange) {
      if (message.role !== "toolResult") continue;
      const name = tools.some(tool => tool.name === message.toolName) ? message.toolName : "unavailable";
      const key = `${name}:${message.isError ? "error" : "ok"}`;
      earlier.set(key, (earlier.get(key) ?? 0) + 1);
    }
  }
}
