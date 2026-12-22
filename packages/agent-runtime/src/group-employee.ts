import { createHash } from "node:crypto";
import { validateToolArguments, type Context, type Message, type Tool, type ToolCall, type ToolResultMessage } from "@earendil-works/pi-ai";
import { addUsage, groupTextCost, type MessageUsage, type ThinkingLevel } from "@pi-desktop/shared";
import { Type } from "typebox";
import { assistantContent } from "./agent-messages.js";
import { imageGenerationParameters } from "./image-generation/tool.js";
import { videoGenerationParameters, videoGenerationDescription } from "./video-generation/tool.js";
import { audioGenerationParameters, audioGenerationDescription } from "./audio-generation/tool.js";
import { computerUseDescription, computerUseParameters } from "./computer-use/tool.js";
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
    parameters: Type.Object({ command: Type.String({ minLength: 1 }), timeout: Type.Optional(Type.Integer({ minimum: 1, maximum: 600 })),
      outputFiles: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 512 }), { maxItems: 16,
        description: "Declare exact project-relative deliverable filenames created by this command. Never repeat work just to obtain receipts." })) }) },
  { name: "BrowserPreview", description: "Open an existing local page in the project or session scratch area for the user.", parameters: Type.Object({ path }) },
  { name: "GenerateImages", description: "Generate or edit requested images. Paid, up to ten outputs. Use returned local paths. Never retry automatically.",
    parameters: Type.Object(imageGenerationParameters) },
  { name: "GenerateVideo", description: videoGenerationDescription, parameters: Type.Object(videoGenerationParameters) },
  { name: "GenerateAudio", description: audioGenerationDescription, parameters: Type.Object(audioGenerationParameters) },
  { name: "Computer", description: computerUseDescription, parameters: Type.Object(computerUseParameters) },
  { name: "Skill", description: "Load the full instructions for an enabled skill by id before following it.",
    parameters: Type.Object({ id: Type.String({ minLength: 1, maxLength: 256, description: "Skill id from the available skills list." }) }) },
];

export type GroupDynamicToolSpec = {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
  mcpServerId?: string;
  risk?: "low" | "medium" | "high";
  planSafeActions?: string[];
};

const protocolCatalog: Tool[] = [
  {
    name: "GroupHandoff",
    description: "Explicitly hand off the next stage to a single eligible teammate by exact roster id. Prefer this tool over text @mentions when transferring ownership.",
    parameters: Type.Object({
      targetId: Type.String({ minLength: 1, maxLength: 128 }),
      summary: Type.Optional(Type.String({ maxLength: 1200 })),
    }),
  },
  {
    name: "GroupAskUser",
    description: "Pause the group and ask the user a concrete question or confirmation before proceeding.",
    parameters: Type.Object({
      question: Type.String({ minLength: 1, maxLength: 1200 }),
      options: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 8 })),
      proposedTargetId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    }),
  },
  {
    name: "GroupTaskPlan",
    description: "Submit a structured dependency-ordered task board for this group run (coordinator brief stage only).",
    parameters: Type.Object({
      tasks: Type.Array(Type.Object({
        kind: Type.Optional(Type.Union([Type.Literal("work"), Type.Literal("review")])),
        id: Type.String({ minLength: 1, maxLength: 32 }),
        title: Type.String({ minLength: 1, maxLength: 160 }),
        assignee: Type.String({ minLength: 1, maxLength: 128 }),
        dependsOn: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 32 }), { maxItems: 12 })),
        outputs: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 512 }), { maxItems: 8 })),
      }), { minItems: 1, maxItems: 12 }),
    }),
  },
];

export type GroupProtocolTaskInput = {
  kind?: "work" | "review";
  id: string;
  title: string;
  assignee: string;
  dependsOn: string[];
  outputs: string[];
};

export type GroupProtocolSignals = {
  handoff?: { targetId: string; summary?: string };
  askUser?: { question: string; options?: string[]; proposedTargetId?: string };
  taskPlan?: GroupProtocolTaskInput[];
};

export function groupEmployeeTools(
  names: readonly string[],
  extraTools?: readonly GroupDynamicToolSpec[],
): Tool[] {
  const result = catalog.filter(t => names.includes(t.name));
  if (!extraTools?.length) return result;
  const seen = new Set(result.map(t => t.name));
  for (const spec of extraTools) {
    if (!names.includes(spec.name) || seen.has(spec.name)) continue;
    seen.add(spec.name);
    result.push({
      name: spec.name,
      description: spec.description || spec.name,
      parameters: (spec.parameters ?? { type: "object", properties: {} }) as Tool["parameters"],
    });
  }
  return result;
}

export function groupProtocolTools(options: { handoff?: boolean; askUser?: boolean; taskPlan?: boolean } = {}): Tool[] {
  return protocolCatalog.filter(tool => {
    if (tool.name === "GroupHandoff") return options.handoff === true;
    if (tool.name === "GroupAskUser") return options.askUser === true;
    if (tool.name === "GroupTaskPlan") return options.taskPlan === true;
    return false;
  });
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

const RECOVERY_NOTE = "The last model response was interrupted or too large. Its calls were not run. " +
  "Keep earlier receipts. Never repeat prior actions. Return a concise answer or one smaller operation at a time.";
const EMPTY_RECOVERY_NOTE = "Your previous response returned no text after tool execution. " +
  "Summarize the verified results concisely or state what remains blocked.";
const MAX_STEP_STREAM_RECOVERIES = 2;
const MAX_TURN_STREAM_RECOVERIES = 6;
const TOOL_RESULT_LIMIT = 16000;
const TOOL_RESULT_HEAD = 11000;
const TOOL_RESULT_TAIL = 4900;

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
  /** Optional explicit protocol tools enabled for this employee turn (intercepted locally, never executed by host). */
  protocolTools?: Tool[];
  /** Called before a stream-drop retry so callers can report live recovery status. */
  onRecovery?: (info: { attempt: number; maxAttempts: number; code: string }) => void;
};

function checkedArgs(tool: Tool, call: ToolCall) {
  const args = call.arguments;
  if (!args || typeof args !== "object" || Array.isArray(args)) return;
  const isDynamic = tool.name.startsWith("mcp_") || tool.name.startsWith("plugin_");
  const hasProperties = Boolean(tool.parameters && typeof tool.parameters === "object" && "properties" in tool.parameters && tool.parameters.properties);
  if (!hasProperties) return isDynamic ? (args as Record<string, unknown>) : undefined;
  const fields = (tool.parameters as { properties: Record<string, unknown> }).properties;
  if (!isDynamic && Object.keys(args).some(key => !Object.hasOwn(fields, key))) return;
  try { return validateToolArguments(tool, call); } catch { return; }
}

function groupError(errorCode: string, message: string): never {
  throw Object.assign(new Error(message), { errorCode });
}

function interruptedErrorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !("errorCode" in error)) return undefined;
  const code = String((error as { errorCode?: unknown }).errorCode ?? "");
  const retriable = (error as { data?: { retriable?: unknown } }).data?.retriable;
  if (retriable === false) return undefined;
  if (
    code === "STREAM_FAILED" ||
    code === "NETWORK_ERROR" ||
    code === "TIMEOUT" ||
    code === "PROVIDER_RATE_LIMITED" ||
    code === "STARAI_AUTH_BUSY" ||
    code === "PROVIDER_ERROR"
  ) {
    return code;
  }
  return undefined;
}

function boundToolResult(text: string): string {
  if (text.length <= TOOL_RESULT_LIMIT) return text;
  return `${text.slice(0, TOOL_RESULT_HEAD)}\n…[truncated ${text.length - TOOL_RESULT_HEAD - TOOL_RESULT_TAIL} chars]…\n${text.slice(-TOOL_RESULT_TAIL)}`;
}

/** Only the active employee sees tool payloads. Compact whole exchanges into
 * local status counts, retaining recent pairs, the task and replay guards.
 * Dynamic recovery notes and compacted receipt summaries are appended as a
 * trailing message rather than mutating systemPrompt, preserving prefix caching. */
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
  let lengthRecovered = false;
  let stepStreamRecoveries = 0;
  let totalStreamRecoveries = 0;
  let emptyRecovered = false;
  let pendingNote = "";
  const protocolSignals: GroupProtocolSignals = {};
  const protocolNames = new Set((options.protocolTools ?? []).map(t => t.name));
  const dynamicTools: GroupDynamicToolSpec[] = (base.tools ?? [])
    .filter(t => t.name.startsWith("mcp_") || t.name.startsWith("plugin_"))
    .map(t => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters as unknown as Record<string, unknown>,
    }));
  const execTools = groupEmployeeTools(base.tools?.map(t => t.name) ?? [], dynamicTools);
  const protocolTools = (options.protocolTools ?? []).filter(t => protocolCatalog.some(c => c.name === t.name));
  const tools = [...execTools, ...protocolTools];

  const remember = (exchange: Message[]) => {
    for (const message of exchange) {
      if (message.role !== "toolResult") continue;
      const name = execTools.some(tool => tool.name === message.toolName) ? message.toolName : "unavailable";
      const key = `${name}:${message.isError ? "error" : "ok"}`;
      earlier.set(key, (earlier.get(key) ?? 0) + 1);
    }
  };

  const compactExchangesFor = (needed: number) => {
    shrinkHistory();
    while (exchanges.length > 1 && groupRequestCost({ ...base, tools, messages: [...base.messages, ...exchanges.flat()] }) + needed > inputBudget) {
      remember(exchanges.shift()!);
    }
  };

  // Separate recovery budgets: one truncation retry per turn, bounded per-step
  // stream recoveries (up to 2/step, 6/turn), and one empty-reply nudge/step.
  const recover = (code: string, kind: "length" | "stream" | "empty" | "context") => {
    signal.throwIfAborted();
    if (kind === "length") {
      if (lengthRecovered) groupError(code, "Group response cannot be recovered within budget");
      lengthRecovered = true;
    } else if (kind === "empty") {
      if (emptyRecovered) groupError(code, "Empty employee response");
      emptyRecovered = true;
    } else if (kind === "stream") {
      if (stepStreamRecoveries >= MAX_STEP_STREAM_RECOVERIES || totalStreamRecoveries >= MAX_TURN_STREAM_RECOVERIES) {
        groupError(code, "Group response cannot be recovered within budget");
      }
      stepStreamRecoveries += 1;
      totalStreamRecoveries += 1;
      options.onRecovery?.({ attempt: totalStreamRecoveries, maxAttempts: MAX_TURN_STREAM_RECOVERIES, code });
    }
    const noteText = kind === "empty" ? EMPTY_RECOVERY_NOTE : RECOVERY_NOTE;
    const noteCost = groupTextCost(noteText) + 24;
    if (groupRequestCost(base) + noteCost > inputBudget) shrinkHistory();
    if (kind === "context") compactExchangesFor(noteCost);
    if (groupRequestCost(base) + noteCost > inputBudget) {
      if (kind === "context") groupError(code, "Group response cannot be recovered within budget");
      pendingNote = "";
    } else {
      pendingNote = noteText;
    }
    recovered = true;
    options.onText?.("");
    onThinking?.("");
  };

  for (;;) {
    signal.throwIfAborted();
    let checkpoint = "";
    const project = (): Context => {
      const notes = [pendingNote, checkpoint].filter(Boolean).join("\n");
      const messages: Message[] = [...base.messages, ...exchanges.flat()];
      if (notes) {
        messages.push({ role: "user", content: notes, timestamp: Date.now() });
      }
      return { ...base, tools, messages };
    };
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
      checkpoint = `[Earlier tool activity; verify results, do not replay] ${JSON.stringify(Object.fromEntries(earlier))}`;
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
      // restart the employee, so recover in-place from the last checkpoint.
      const code = interruptedErrorCode(error);
      if (!exchanges.length || !code) throw error;
      if (stepStreamRecoveries >= MAX_STEP_STREAM_RECOVERIES || totalStreamRecoveries >= MAX_TURN_STREAM_RECOVERIES) throw error;
      usage = addUsage(usage, observed);
      recover("GROUP_INTERRUPTED", "stream");
      continue;
    }
    signal.throwIfAborted();
    usage = addUsage(usage, response.usage);
    const assistant = response.result;
    if (assistant.stopReason === "length") {
      recover("GROUP_OUTPUT_LIMIT", "length");
      continue;
    }
    const calls = assistant.content.filter((part): part is ToolCall => part.type === "toolCall");
    if (!calls.length) {
      const text = assistantContent(assistant.content).text.trim();
      if (!text) {
        if (exchanges.length && !emptyRecovered) {
          recover("EMPTY_COMPLETION", "empty");
          continue;
        }
        throw Object.assign(new Error("Empty employee response"), { errorCode: "EMPTY_COMPLETION" });
      }
      return { text, usage, ...(Object.keys(protocolSignals).length ? { protocolSignals } : {}) };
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
      // Compact older exchanges before rejecting the batch, and never grow the prompt.
      if (exchanges.length > 0) {
        while (exchanges.length > 0 && minimumCost() > inputBudget) {
          remember(exchanges.shift()!);
        }
      }
      if (minimumCost() > inputBudget) {
        if (recovered) groupError("GROUP_TOOL_CONTEXT", "Employee exchange exceeds group budget");
        recover("GROUP_TOOL_CONTEXT", "context");
        continue;
      }
    }
    pendingNote = "";
    stepStreamRecoveries = 0;
    emptyRecovered = false;
    acceptedSummary = currentSummary.trim();
    for (const call of calls) {
      signal.throwIfAborted();
      const tool = tools.find(t => t.name === call.name);
      const args = tool && checkedArgs(tool, call);
      if (args && protocolNames.has(call.name) && !seen.has(call.id)) {
        seen.add(call.id);
        let protocolReply: EmployeeToolReply = { isError: false, text: "Recorded." };
        if (call.name === "GroupHandoff" && typeof args.targetId === "string") {
          protocolSignals.handoff = {
            targetId: args.targetId.trim(),
            ...(typeof args.summary === "string" && args.summary.trim() ? { summary: args.summary.trim().slice(0, 1200) } : {}),
          };
          protocolReply = { isError: false, text: "Handoff recorded. Deliver your concise closing summary now." };
        } else if (call.name === "GroupAskUser" && typeof args.question === "string") {
          protocolSignals.askUser = {
            question: args.question.trim(),
            ...(Array.isArray(args.options) ? { options: args.options.filter((v: unknown): v is string => typeof v === "string").slice(0, 8) } : {}),
            ...(typeof args.proposedTargetId === "string" && args.proposedTargetId.trim()
              ? { proposedTargetId: args.proposedTargetId.trim() } : {}),
          };
          protocolReply = { isError: false, text: "Question recorded. Present the question clearly to the user and stop." };
        } else if (call.name === "GroupTaskPlan" && Array.isArray(args.tasks)) {
          protocolSignals.taskPlan = args.tasks
            .filter((t: unknown): t is Record<string, unknown> => Boolean(t && typeof t === "object"))
            .map((t: Record<string, unknown>) => ({
              id: String(t.id ?? "").trim(),
              ...(t.kind === "review" || t.kind === "work" ? { kind: t.kind } : {}),
              title: String(t.title ?? "").trim(),
              assignee: String(t.assignee ?? "").trim(),
              dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn.map(String) : [],
              outputs: Array.isArray(t.outputs) ? t.outputs.map(String) : [],
            }));
          protocolReply = { isError: false, text: "Task plan recorded. Summarize the plan briefly and hand off." };
        }
        exchange.push({
          role: "toolResult", toolCallId: call.id, toolName: call.name,
          content: [{ type: "text", text: protocolReply.text }], isError: protocolReply.isError, timestamp: Date.now(),
        });
        continue;
      }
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
      if (reply.finishTurn) {
        return { text: reply.text, usage, ...(Object.keys(protocolSignals).length ? { protocolSignals } : {}) };
      }
      const text = boundToolResult(reply.text);
      const result: ToolResultMessage = { role: "toolResult", toolCallId: call.id, toolName: call.name,
        content: [{ type: "text", text }], isError: reply.isError, timestamp: Date.now() };
      exchange.push(result);
    }
    exchanges.push(exchange);
  }
}
