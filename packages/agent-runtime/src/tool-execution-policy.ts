/** Logical tool policy. Only Host can prove that file resources are independent. */
import type { AssistantMessage } from "@earendil-works/pi-ai";

// Keep the stable provider prefix consistent with the admission rules below.
// The Host still validates and orders every call, including legacy serial writes.
export function fileBatchGuidance(tools?: ReadonlySet<string>): string[] {
  const guidance: string[] = [];
  if (!tools || tools.has("Read") || tools.has("Glob") || tools.has("Grep")) {
    guidance.push("Batch independent Read, Glob and Grep calls in one response where available. Prefer targeted ranges and bounded searches over large shell dumps.");
  }
  if (!tools || tools.has("Write") || tools.has("Edit")) {
    guidance.push("When writes are permitted, batch independent edits to distinct files in one response. Combine related changes to the same file in one Edit when possible.");
  }
  if (guidance.length) guidance.push("Use separate responses for dependent steps. Keep Bash and other sequential tools out of parallel batches.");
  return guidance;
}

export const DELEGATION_GUIDANCE = [
  "## Delegation",
  "When Task is permitted, delegate independent work early on large changes where parallel work saves time or context. Keep small or tightly coupled tasks local.",
  "For example, have a delegate trace a second module while you work on the first, or run independent checks against stable files. Give each writer exclusive files. Continue your own work and collect reports before integrating.",
  "No recursive delegation, duplicate work, or agent debates.",
  "If the user names an expert, use that exact role. Copy only the user's exact relevant words into Task.userRequest and put your additions in Task.task. Do not substitute a role or add conflicting instructions. If the role is unavailable or the relevant text is unclear, tell the user or ask for clarification.",
  "Allow at most one optional review pass unless the user requests more. Fix and retest concrete, in-scope defects without restarting broad reviews.",
  "Do not invent objections or turn speculative risks into blockers. Stop when the requested work is complete and relevant checks pass, or report a genuine blocker.",
].join("\n");

export type ToolExecutionSpec = { mode: "parallel" | "sequential"; file?: true };
export const TOOL_EXECUTION_SPECS: Readonly<Record<string, ToolExecutionSpec>> = {
  Read: { mode: "parallel", file: true },
  Glob: { mode: "parallel", file: true },
  Grep: { mode: "parallel", file: true },
  Write: { mode: "parallel", file: true },
  Edit: { mode: "parallel", file: true },
  Task: { mode: "parallel" },
};

export function toolExecutionMode(name: string, hostFileBatches = false): "parallel" | "sequential" {
  if (!hostFileBatches && (name === "Write" || name === "Edit")) return "sequential";
  return TOOL_EXECUTION_SPECS[name]?.mode ?? "sequential";
}

export function resolveBatchExecutionMode(message: AssistantMessage): "parallel" | "sequential" | undefined {
  const names = message.content.filter((b) => b.type === "toolCall").map((b) => b.name);
  return names.includes("Task") && names.some((name) => TOOL_EXECUTION_SPECS[name]?.file)
    ? "sequential" : undefined;
}

export function resolveTaskExecutionMode(lastMessage: unknown): "parallel" | "sequential" {
  if (typeof lastMessage === "object" && lastMessage !== null
    && (lastMessage as { role?: unknown }).role === "assistant"
    && Array.isArray((lastMessage as { content?: unknown }).content)
    && resolveBatchExecutionMode(lastMessage as AssistantMessage) === "sequential") return "sequential";
  return "parallel";
}

export function withDynamicTaskExecutionMode<T extends { name: string; executionMode?: "parallel" | "sequential" }>(
  tool: T, getLastMessage: () => unknown,
): T {
  if (tool.name !== "Task" || tool.executionMode !== "parallel") return tool;
  return Object.defineProperty(tool, "executionMode", {
    enumerable: true, configurable: true, get: () => resolveTaskExecutionMode(getLastMessage()),
  });
}
