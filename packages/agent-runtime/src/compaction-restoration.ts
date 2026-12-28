import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ContextBudget } from "./context-budget.js";
import type { RuntimeHost } from "./host-client.js";
import { SKILL_TOOL_NAME } from "./plugin-skills-prompt.js";

export const MAX_RESTORED_FILES = 5;
export const MAX_RESTORED_FILE_LINES = 120;
export const MAX_RESTORED_FILE_CHARS = 4_000;
export const MAX_RESTORED_FILES_TOTAL_CHARS = 16_000;
export const MAX_RESTORED_SKILLS_TOTAL_CHARS = 12_000;
export const MAX_RESTORED_PLAN_CHARS = 8_000;
export const MAX_TOTAL_RESTORATION_CHARS = 28_000;
const RESTORE_FILE_READ_TIMEOUT_MS = 1_500;
const MAX_RESTORATION_BUDGET_RATIO = 0.2;
const APPROX_CHARS_PER_TOKEN = 3.5;

export type ActiveApprovedPlanSnapshot = {
  title: string;
  relativePath: string;
  plan: string;
};

export type RestoredSkillEntry = {
  id: string;
  content: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (block): block is { type: "text"; text: string } =>
        isRecord(block) && block.type === "text" && typeof block.text === "string",
    )
    .map((block) => block.text)
    .join("\n");
}

function clipText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const keep = Math.max(0, maxChars - 32);
  return `${text.slice(0, keep)}\n... [truncated]`;
}

/**
 * Harvest unique non-error `Skill` tool documents loaded in the pre-compaction
 * message window so compaction never wipes out loaded workflow instructions.
 */
export function extractLoadedSkills(
  messages: readonly AgentMessage[],
): RestoredSkillEntry[] {
  const skillIdByCallId = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const block of message.content as readonly unknown[]) {
      if (!isRecord(block) || block.type !== "toolCall") continue;
      if (block.name !== SKILL_TOOL_NAME || typeof block.id !== "string") continue;
      const args = isRecord(block.arguments) ? block.arguments : undefined;
      const id = typeof args?.id === "string" ? args.id.trim() : "";
      if (id) skillIdByCallId.set(block.id, id);
    }
  }

  const latestBySkillId = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "toolResult") continue;
    const msg = message as AgentMessage & {
      toolCallId?: string;
      toolName?: string;
      content?: unknown;
      isError?: boolean;
    };
    if (msg.isError || msg.toolName !== SKILL_TOOL_NAME) continue;
    const skillId =
      typeof msg.toolCallId === "string"
        ? skillIdByCallId.get(msg.toolCallId)
        : undefined;
    const body = extractText(msg.content).trim();
    if (!skillId || !body) continue;
    latestBySkillId.delete(skillId);
    latestBySkillId.set(skillId, body);
  }

  return [...latestBySkillId.entries()].map(([id, content]) => ({ id, content }));
}

export function selectRestorationFilePaths(fileOps: {
  edited: ReadonlySet<string>;
  written: ReadonlySet<string>;
  read: ReadonlySet<string>;
}): string[] {
  // Prioritize actively edited/written files over read-only inspections; keep
  // newest entries first by reversing set insertion order.
  const ordered: string[] = [];
  const seen = new Set<string>();
  const add = (paths: ReadonlySet<string>) => {
    for (const path of [...paths].reverse()) {
      const trimmed = path.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      ordered.push(trimmed);
      if (ordered.length >= MAX_RESTORED_FILES) return;
    }
  };
  add(fileOps.edited);
  if (ordered.length < MAX_RESTORED_FILES) add(fileOps.written);
  if (ordered.length < MAX_RESTORED_FILES) add(fileOps.read);
  return ordered;
}

function readResultText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!isRecord(content)) return undefined;
  if (typeof content.content === "string") return content.content;
  if (typeof content.text === "string") return content.text;
  return undefined;
}

/**
 * Build a bounded post-compaction restoration block containing:
 * 1. The active approved implementation plan (if running an approved plan);
 * 2. Previously loaded `Skill` documents from the compacted range;
 * 3. Freshly re-read workspace snapshots (with live Hashline tags + seen_lines)
 *    for the top recently modified/read files so the model can resume edits
 *    immediately without burning turns re-reading files.
 */
export async function buildPostCompactionRestoration(opts: {
  sessionId: string;
  turnId?: string;
  mode: string;
  host: RuntimeHost;
  budget: Pick<ContextBudget, "hardLimit">;
  fileOps: {
    edited: ReadonlySet<string>;
    written: ReadonlySet<string>;
    read: ReadonlySet<string>;
  };
  messagesToSummarize: readonly AgentMessage[];
  activeApprovedPlan?: ActiveApprovedPlanSnapshot;
  workspaceRoot?: string;
  remoteWorkspace?: boolean;
  signal?: AbortSignal;
}): Promise<string | undefined> {
  const budgetCharCap = Math.min(
    MAX_TOTAL_RESTORATION_CHARS,
    Math.floor(opts.budget.hardLimit * MAX_RESTORATION_BUDGET_RATIO * APPROX_CHARS_PER_TOKEN),
  );
  if (budgetCharCap < 512) return undefined;

  let remaining = budgetCharCap;
  const sections: string[] = [];

  if (opts.activeApprovedPlan && remaining > 256) {
    const planBudget = Math.min(MAX_RESTORED_PLAN_CHARS, remaining);
    const planBody = clipText(opts.activeApprovedPlan.plan.trim(), planBudget);
    const block = [
      `### Restored Approved Plan (${opts.activeApprovedPlan.relativePath}: ${opts.activeApprovedPlan.title})`,
      planBody,
    ].join("\n");
    if (block.length <= remaining) {
      sections.push(block);
      remaining -= block.length;
    }
  }

  const loadedSkills = extractLoadedSkills(opts.messagesToSummarize);
  if (loadedSkills.length > 0 && remaining > 256) {
    let skillRemaining = Math.min(MAX_RESTORED_SKILLS_TOTAL_CHARS, remaining);
    const skillBlocks: string[] = [];
    for (const skill of [...loadedSkills].reverse()) {
      if (skillRemaining < 200) break;
      const body = clipText(skill.content, skillRemaining - 64);
      const entry = `#### Skill \`${skill.id}\`\n${body}`;
      skillBlocks.push(entry);
      skillRemaining -= entry.length;
    }
    if (skillBlocks.length > 0) {
      const block = ["### Restored Loaded Skills", ...skillBlocks].join("\n\n");
      sections.push(block);
      remaining -= block.length;
    }
  }

  if (!opts.remoteWorkspace && opts.workspaceRoot && remaining > 512) {
    const paths = selectRestorationFilePaths(opts.fileOps);
    let filesRemaining = Math.min(MAX_RESTORED_FILES_TOTAL_CHARS, remaining);
    const fileBlocks: string[] = [];
    for (const path of paths) {
      if (opts.signal?.aborted || filesRemaining < 256) break;
      try {
        const res = await opts.host.call<{
          ok?: boolean;
          isError?: boolean;
          denied?: boolean;
          content?: unknown;
        }>(
          "tools.execute",
          {
            sessionId: opts.sessionId,
            toolCallId: `compaction-restore:${path}`,
            ...(opts.turnId ? { turnId: opts.turnId } : {}),
            mode: opts.mode,
            toolName: "Read",
            workspaceOnly: true,
            args: { path, offset: 0, limit: MAX_RESTORED_FILE_LINES },
          },
          RESTORE_FILE_READ_TIMEOUT_MS,
        );
        if (!res?.ok || res.isError || res.denied) continue;
        const text = readResultText(res.content)?.trim();
        if (!text) continue;
        const snippet = clipText(text, Math.min(MAX_RESTORED_FILE_CHARS, filesRemaining - 64));
        const entry = `#### File \`${path}\`\n${snippet}`;
        fileBlocks.push(entry);
        filesRemaining -= entry.length;
      } catch {
        // Best-effort: missing, binary, or timed-out files are simply skipped.
      }
    }
    if (fileBlocks.length > 0) {
      sections.push(
        [
          "### Restored Active Workspace Files (live tags refreshed)",
          ...fileBlocks,
        ].join("\n\n"),
      );
    }
  }

  if (sections.length === 0) return undefined;
  return [
    "<post-compaction-context>",
    "Automatically restored working state (plan, loaded skills, and fresh snapshots of active files):",
    "",
    ...sections,
    "</post-compaction-context>",
  ].join("\n");
}
