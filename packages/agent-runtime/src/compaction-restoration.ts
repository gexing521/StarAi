import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ContextBudget } from "./context-budget.js";
import type { RuntimeHost } from "./host-client.js";
import { SKILL_TOOL_NAME } from "./plugin-skills-prompt.js";
import { charBudgetWithinOutputCap, estimateOutputCapInputTokens } from "./output-cap.js";

export const MAX_RESTORED_FILES = 5;
export const MAX_RESTORED_FILE_LINES = 120;
export const MAX_RESTORED_FILE_CHARS = 4_000;
export const MAX_RESTORED_FILES_TOTAL_CHARS = 16_000;
export const MAX_RESTORED_SKILLS_TOTAL_CHARS = 12_000;
export const MAX_RESTORED_PLAN_CHARS = 8_000;
export const MAX_TOTAL_RESTORATION_CHARS = 28_000;
const RESTORE_FILE_READ_TIMEOUT_MS = 1_500;
const MAX_RESTORATION_BUDGET_RATIO = 0.2;
const RESTORATION_START = "<post-compaction-context>\nAutomatically restored working state (plan, loaded skills, and fresh snapshots of active files):\n\n";
const RESTORATION_END = "\n</post-compaction-context>";

/** Legacy checkpoints appended transient snapshots to the durable summary. */
export function withoutLegacyRestoration(summary: string): string {
  const start = summary.indexOf(`\n\n${RESTORATION_START}`);
  return start >= 0 && summary.trimEnd().endsWith(RESTORATION_END) ? summary.slice(0, start) : summary;
}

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
  const tokenCap = Math.floor(opts.budget.hardLimit * MAX_RESTORATION_BUDGET_RATIO);
  if (tokenCap < 128) return undefined;
  const wrap = (content: string) => `${RESTORATION_START}${content}${RESTORATION_END}`;
  const sections: string[] = [];
  let remaining = MAX_TOTAL_RESTORATION_CHARS - wrap("").length;
  // Charge headers, separators and markup against the same estimator used to
  // cap requests. Earlier sections have priority; never split the wrapper.
  function append(header: string, body: string, ceiling: number): number {
    const prefix = `${sections.length ? "\n\n" : ""}${header}\n`;
    const maxChars = Math.min(ceiling, remaining - prefix.length, body.length);
    if (maxChars <= 0) return 0;
    const render = (n: number) => `${prefix}${clipText(body, n)}`;
    const current = sections.join("");
    const n = charBudgetWithinOutputCap(tokenCap, maxChars, size => wrap(current + render(size)));
    const entry = render(n);
    if (entry.length > remaining || (n < body.length && n <= 32) ||
        estimateOutputCapInputTokens({ messages: [{ role: "user", content: wrap(current + entry) }] }) > tokenCap) {
      remaining = 0;
      return 0;
    }
    sections.push(entry);
    remaining = n < maxChars ? 0 : remaining - entry.length;
    return entry.length;
  }
  if (opts.activeApprovedPlan) {
    const { relativePath, title, plan } = opts.activeApprovedPlan;
    append(`### Restored Approved Plan (${relativePath}: ${title})`, plan.trim(), MAX_RESTORED_PLAN_CHARS);
  }

  const loadedSkills = extractLoadedSkills(opts.messagesToSummarize);
  if (loadedSkills.length > 0 && remaining > 256) {
    let skillRemaining = Math.min(MAX_RESTORED_SKILLS_TOTAL_CHARS, remaining);
    let heading = "### Restored Loaded Skills\n\n";
    for (const skill of [...loadedSkills].reverse()) {
      if (remaining < 200 || skillRemaining < 200) break;
      const header = `${heading}#### Skill \`${skill.id}\``;
      const used = append(header, skill.content, skillRemaining - header.length - 3);
      if (used) heading = "";
      skillRemaining -= used;
    }
  }

  if (!opts.remoteWorkspace && opts.workspaceRoot && remaining > 512) {
    const paths = selectRestorationFilePaths(opts.fileOps);
    let filesRemaining = Math.min(MAX_RESTORED_FILES_TOTAL_CHARS, remaining);
    let heading = "### Restored Active Workspace Files (live tags refreshed)\n\n";
    for (const path of paths) {
      if (opts.signal?.aborted || remaining < 256 || filesRemaining < 256) break;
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
        const { tag, totalLines } = isRecord(res.content) ? res.content : {};
        const metadata = [
          typeof tag === "string" && /^[0-9a-f]{4}$/i.test(tag) ? `tag: ${tag.toUpperCase()}` : undefined,
          typeof totalLines === "number" && Number.isSafeInteger(totalLines) && totalLines >= 0
            ? `${totalLines} lines total` : undefined,
        ].filter(Boolean).join(", ");
        const header = `${heading}#### File \`${path}\`${metadata ? ` (${metadata})` : ""}`;
        const used = append(header, text, Math.min(MAX_RESTORED_FILE_CHARS, filesRemaining - header.length - 3));
        if (used) heading = "";
        filesRemaining -= used;
      } catch {
        // Best-effort: missing, binary, or timed-out files are simply skipped.
      }
    }
  }

  return sections.length ? wrap(sections.join("")) : undefined;
}
