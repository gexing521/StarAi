import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { SubagentDefinition } from "@pi-desktop/shared";
import { staticDesktopSystemPrefix } from "./anthropic-cache-boundary.js";
import { SUBAGENT_INHERIT_DENY_TOOLS } from "@pi-desktop/shared";

export type SubagentContextMode = "fresh" | "fork";
export type SubagentIsolationMode = "inherit" | "worktree";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const SUBAGENT_INHERIT_DENY_SET = new Set<string>(SUBAGENT_INHERIT_DENY_TOOLS);

function hasToolCalls(message: AgentMessage): boolean {
  return (
    message.role === "assistant" &&
    Array.isArray(message.content) &&
    (message.content as readonly unknown[]).some(
      (block) => isRecord(block) && block.type === "toolCall",
    )
  );
}

/**
 * Snapshot the parent conversation up to the last settled boundary so a forked
 * subagent inherits the exact byte-for-byte cached message prefix without any
 * unmatched trailing `toolCall` (such as the open assistant turn that invoked
 * `Task`).
 */
export function snapshotSettledParentMessages(
  parentMessages: readonly AgentMessage[],
): AgentMessage[] {
  let end = parentMessages.length;
  while (end > 0) {
    const last = parentMessages[end - 1]!;
    // Strip any trailing assistant turn containing tool calls that have no
    // corresponding tool results yet (e.g. the open turn invoking `Task`).
    if (hasToolCalls(last)) {
      end -= 1;
      continue;
    }
    // If the prefix ends with a run of `toolResult` messages, verify that
    // EVERY toolCall in the preceding assistant turn is settled inside this
    // run. If any call is still missing (e.g. parallel tool calls where `Task`
    // is still open), strip that whole open turn and keep walking back.
    if (last.role === "toolResult") {
      let resultStart = end;
      const resultIds = new Set<string>();
      while (resultStart > 0 && parentMessages[resultStart - 1]!.role === "toolResult") {
        resultStart -= 1;
        const msg = parentMessages[resultStart] as AgentMessage & { toolCallId?: string };
        if (typeof msg.toolCallId === "string") resultIds.add(msg.toolCallId);
      }
      if (resultStart > 0 && hasToolCalls(parentMessages[resultStart - 1]!)) {
        const assistantMsg = parentMessages[resultStart - 1] as { content?: unknown };
        const callIds = (Array.isArray(assistantMsg.content) ? assistantMsg.content : [])
          .filter((b): b is { type: "toolCall"; id: string } =>
            isRecord(b) && b.type === "toolCall" && typeof b.id === "string",
          )
          .map((b) => b.id);
        const allSettled = callIds.length > 0 && callIds.every((id) => resultIds.has(id));
        if (allSettled) {
          return parentMessages.slice(0, end);
        }
        end = resultStart - 1;
        continue;
      }
    }
    break;
  }
  return parentMessages.slice(0, end);
}

/**
 * Build cache-sharing tools for a forked subagent:
 * - Preserves the EXACT parent tool list and ordering on the wire so provider
 *   prompt caches (tools + system + message prefix) hit from token 0.
 * - Routes allowed tools through the delegate's scoped executors.
 * - Replaces every disallowed tool (including recursive `Task*`, `EnterPlanMode`,
 *   `asktool`, `codemode`, and write-scope withheld tools) with a hard-denied
 *   stub executor so privileges can never escalate.
 */
export function buildForkedSubagentTools(
  parentTools: readonly AgentTool[],
  scopedAllowedTools: readonly AgentTool[],
): {
  tools: AgentTool[];
  allowedNames: ReadonlySet<string>;
} {
  const allowedByName = new Map<string, AgentTool>();
  for (const tool of scopedAllowedTools) {
    if (!SUBAGENT_INHERIT_DENY_SET.has(tool.name)) {
      allowedByName.set(tool.name, tool);
    }
  }
  const allowedNames = new Set(allowedByName.keys());
  const seen = new Set<string>();
  const tools: AgentTool[] = [];

  for (const parentTool of parentTools) {
    seen.add(parentTool.name);
    const allowed = allowedByName.get(parentTool.name);
    if (allowed) {
      tools.push(allowed);
    } else {
      tools.push({
        ...parentTool,
        executionMode: "sequential",
        execute: async () => ({
          content: [
            {
              type: "text",
              text: `Tool "${parentTool.name}" is disabled for this forked subagent. Use only your allowed tools: ${[...allowedNames].join(", ")}.`,
            },
          ],
          details: { errorCode: "SUBAGENT_TOOL_DENIED", tool: parentTool.name },
          isError: true,
        }),
      });
    }
  }

  for (const [name, tool] of allowedByName.entries()) {
    if (!seen.has(name)) tools.push(tool);
  }

  return { tools, allowedNames };
}

export function formatForkedSubagentBrief(opts: {
  definition: SubagentDefinition;
  brief: string;
  allowedToolNames: readonly string[];
  writeScope?: readonly string[];
}): string {
  const scopeLine = opts.writeScope
    ? opts.writeScope.length === 0
      ? "Write scope: READ-ONLY (no file modifications permitted)."
      : `Write scope: you may ONLY write/edit inside: ${opts.writeScope.join(", ")}.`
    : undefined;
  return [
    `<forked_subagent_task role="${opts.definition.name}">`,
    `You are now operating as the forked "${opts.definition.name}" subagent (${opts.definition.description}).`,
    "You inherited the parent conversation prefix directly so you already have full context — do NOT redundantly re-read files already present above unless verifying recent edits.",
    `Allowed tools for this subagent: ${opts.allowedToolNames.join(", ")}. Do not call any other tool (including Task*, asktool, TodoWrite, or mode transitions).`,
    ...(scopeLine ? [scopeLine] : []),
    ...(opts.definition.prompt.trim()
      ? ["", "Role instructions:", opts.definition.prompt.trim()]
      : []),
    "",
    "Assigned task:",
    opts.brief,
    "</forked_subagent_task>",
  ].join("\n");
}

export function canForkParentCache(opts: {
  parentProviderId: string;
  parentModelId: string;
  childProviderId: string;
  childModelId: string;
}): boolean {
  return (
    opts.parentProviderId === opts.childProviderId &&
    opts.parentModelId === opts.childModelId
  );
}

export function forkedStaticSystemPrefix(
  parentComposedSections: Record<string, string | undefined>,
): string | undefined {
  return staticDesktopSystemPrefix(parentComposedSections);
}
