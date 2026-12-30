import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { isWithinRoot } from "./project-instructions.js";

export const MAX_TRACKED_REMINDER_FILES = 24;
export const MAX_HASHABLE_REMINDER_FILE_BYTES = 2 * 1024 * 1024;
export const DISK_SCAN_COOLDOWN_MS = 1_000;
export const TODO_REMINDER_TOOL_INTERVAL = 10;
export const MAX_TODO_REMINDERS_PER_TURN = 2;
export const MAX_SYSTEM_REMINDER_CHARS = 480;

const REMINDER_ELIGIBLE_TOOLS = new Set([
  "Read",
  "Edit",
  "Write",
  "Glob",
  "Grep",
  "Bash",
]);

const FILE_TRACKING_TOOLS = new Set(["Read", "Edit", "Write"]);

type TrackedFileWatermark = {
  resolvedPath: string;
  displayPath: string;
  mtimeMs: number;
  size: number;
  tag?: string;
  normalizedDigest?: string;
};

type ActiveTodoSummary = {
  completed: number;
  total: number;
  inProgress?: string;
  pending: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeNormalizedText(bytes: Buffer): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    const evenLen = bytes.length - ((bytes.length - 2) % 2);
    return new TextDecoder("utf-16le", { fatal: false }).decode(
      bytes.subarray(2, evenLen),
    );
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const bodyLen = bytes.length - 2 - ((bytes.length - 2) % 2);
    const swapped = Buffer.allocUnsafe(bodyLen);
    for (let i = 0; i < bodyLen; i += 2) {
      swapped[i] = bytes[2 + i + 1]!;
      swapped[i + 1] = bytes[2 + i]!;
    }
    return new TextDecoder("utf-16le", { fatal: false }).decode(swapped);
  }
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    return bytes.subarray(3).toString("utf8");
  }
  return bytes.toString("utf8");
}

function normalizedHashDigest(bytes: Buffer): { tag: string; digestHex: string } {
  const lf = decodeNormalizedText(bytes)
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const hashInput =
    lf.length === 0
      ? ""
      : lf
          .split("\n")
          .map((line) => line.replace(/[ \t\r]+$/, ""))
          .join("\n");
  const digest = createHash("sha256")
    .update(Buffer.from(hashInput, "utf8"))
    .digest();
  const low16 = ((digest[30]! << 8) | digest[31]!) >>> 0;
  return {
    tag: low16.toString(16).toUpperCase().padStart(4, "0"),
    digestHex: digest.toString("hex"),
  };
}

/**
 * Matches `crates/host-core/src/tools/hashline/tag.rs` (`tag_of_lf_text`) so
 * mtime-only touches or trailing-whitespace-only saves never emit false stale
 * tag reminders.
 */
export function computeNormalizedHashlineTag(bytes: Buffer): string {
  return normalizedHashDigest(bytes).tag;
}

function clipItem(text: string, maxChars: number): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxChars) return singleLine;
  return `${singleLine.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function isValidHexTag(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-fA-F]{4}$/.test(value);
}

export type ObserveToolResultReminderInput = {
  toolName: string;
  params?: Record<string, unknown>;
  rawContent: unknown;
  ok: boolean;
  mode: string;
  workspaceRoot?: string;
  now?: number;
};

/**
 * Append-only, cache-safe `<system-reminder>` generator for parent workspace
 * tool results:
 * - Never mutates prior messages, system prompts, tool declarations, or UI
 *   `details` payloads.
 * - Emits 0 tokens unless a previously read/edited workspace file changed on
 *   disk out-of-band (IDE edit, formatter via Bash, sibling checkout write) or
 *   an active `TodoWrite` checklist has drifted across many tool calls.
 * - Reports each disk modification at most once by advancing its watermark on
 *   claim, and serializes concurrent scans so parallel tool batches never emit
 *   duplicate reminders.
 */
export class ToolResultReminderTracker {
  private readonly trackedFiles = new Map<string, TrackedFileWatermark>();
  private activeTodos?: ActiveTodoSummary;
  private toolCallsSinceTodoAnchor = 0;
  private todoRemindersThisTurn = 0;
  private lastDiskScanAt = 0;
  private scanChain: Promise<void> = Promise.resolve();

  startTurn(): void {
    this.toolCallsSinceTodoAnchor = 0;
    this.todoRemindersThisTurn = 0;
    this.lastDiskScanAt = 0;
  }

  clear(): void {
    this.trackedFiles.clear();
    this.activeTodos = undefined;
    this.toolCallsSinceTodoAnchor = 0;
    this.todoRemindersThisTurn = 0;
    this.lastDiskScanAt = 0;
  }

  recordTodoWrite(rawTodos: unknown): void {
    this.toolCallsSinceTodoAnchor = 0;
    if (!Array.isArray(rawTodos) || rawTodos.length === 0) {
      this.activeTodos = undefined;
      return;
    }
    let completed = 0;
    let total = 0;
    let inProgress: string | undefined;
    const pending: string[] = [];
    for (const entry of rawTodos) {
      if (!isRecord(entry) || typeof entry.content !== "string") continue;
      const content = entry.content.trim();
      const status = typeof entry.status === "string" ? entry.status : "";
      if (!content) continue;
      if (status === "cancelled") continue;
      total += 1;
      if (status === "completed") {
        completed += 1;
      } else if (status === "in_progress" && !inProgress) {
        inProgress = clipItem(content, 48);
      } else if (status === "pending" || status === "in_progress") {
        pending.push(clipItem(content, 40));
      }
    }
    if (!inProgress && pending.length === 0) {
      this.activeTodos = undefined;
      return;
    }
    this.activeTodos = { completed, total, inProgress, pending };
  }

  async observeToolResult(
    input: ObserveToolResultReminderInput,
  ): Promise<string | undefined> {
    if (!REMINDER_ELIGIBLE_TOOLS.has(input.toolName)) return undefined;

    const now = input.now ?? Date.now();
    const notes: string[] = [];

    if (input.workspaceRoot) {
      const diskNote = await this.serializedDiskCheck(input, now);
      if (diskNote) notes.push(diskNote);
    }

    const todoNote = this.claimTodoDriftNote(input.mode);
    if (todoNote) notes.push(todoNote);

    if (notes.length === 0) return undefined;
    const maxBodyChars =
      MAX_SYSTEM_REMINDER_CHARS - "<system-reminder>\n\n</system-reminder>".length;
    const joined = notes.join("\n");
    const bounded =
      joined.length <= maxBodyChars
        ? joined
        : `${joined.slice(0, Math.max(1, maxBodyChars - 1)).trimEnd()}…`;
    return `<system-reminder>\n${bounded}\n</system-reminder>`;
  }

  private serializedDiskCheck(
    input: ObserveToolResultReminderInput,
    now: number,
  ): Promise<string | undefined> {
    let resolvedNote: string | undefined;
    const run = this.scanChain.then(async () => {
      resolvedNote = await this.updateAndScanFiles(input, now);
    });
    this.scanChain = run.catch(() => undefined);
    return run.then(() => resolvedNote);
  }

  private async resolveWorkspaceFile(
    workspaceRoot: string,
    rawPath: string,
  ): Promise<{ key: string; resolvedPath: string } | undefined> {
    const trimmed = rawPath.trim();
    if (!trimmed) return undefined;
    const root = resolve(workspaceRoot);
    const canonicalRoot = await realpath(root).catch(() => root);
    const candidate = resolve(root, trimmed);
    const canonicalCandidate = await realpath(candidate).catch(() => candidate);
    if (!isWithinRoot(canonicalRoot, canonicalCandidate)) return undefined;
    return { key: canonicalCandidate, resolvedPath: canonicalCandidate };
  }

  private touchTracked(key: string, entry: TrackedFileWatermark): void {
    this.trackedFiles.delete(key);
    this.trackedFiles.set(key, entry);
    while (this.trackedFiles.size > MAX_TRACKED_REMINDER_FILES) {
      const oldest = this.trackedFiles.keys().next().value;
      if (oldest === undefined) break;
      this.trackedFiles.delete(oldest);
    }
  }

  private async updateCurrentToolWatermark(
    input: ObserveToolResultReminderInput,
    workspaceRoot: string,
  ): Promise<string | undefined> {
    if (!input.ok || !FILE_TRACKING_TOOLS.has(input.toolName)) return undefined;
    const content = isRecord(input.rawContent) ? input.rawContent : undefined;
    const rootLabel = typeof content?.root === "string" ? content.root : "workspace";
    if (rootLabel !== "workspace") return undefined;

    if (input.toolName === "Edit") {
      if (content?.deleted === true) {
        const deletedPath =
          typeof content.path === "string"
            ? content.path
            : typeof input.params?.path === "string"
              ? input.params.path
              : undefined;
        if (deletedPath) {
          const resolved = await this.resolveWorkspaceFile(workspaceRoot, deletedPath);
          if (resolved) this.trackedFiles.delete(resolved.key);
          return resolved?.key;
        }
        return undefined;
      }
      if (typeof content?.movedFrom === "string") {
        const movedFrom = await this.resolveWorkspaceFile(workspaceRoot, content.movedFrom);
        if (movedFrom) this.trackedFiles.delete(movedFrom.key);
      }
    }

    const displayPath =
      typeof content?.path === "string"
        ? content.path
        : typeof input.params?.path === "string"
          ? input.params.path
          : undefined;
    if (!displayPath) return undefined;

    const resolved = await this.resolveWorkspaceFile(workspaceRoot, displayPath);
    if (!resolved) return undefined;

    try {
      const st = await stat(resolved.resolvedPath);
      if (!st.isFile()) return undefined;
      const previous = this.trackedFiles.get(resolved.key);
      let tag = isValidHexTag(content?.tag)
        ? content.tag.toUpperCase()
        : previous?.tag;
      let normalizedDigest: string | undefined;
      if (st.size <= MAX_HASHABLE_REMINDER_FILE_BYTES) {
        const computed = normalizedHashDigest(await readFile(resolved.resolvedPath));
        tag ??= computed.tag;
        normalizedDigest = computed.digestHex;
      }
      this.touchTracked(resolved.key, {
        resolvedPath: resolved.resolvedPath,
        displayPath,
        mtimeMs: st.mtimeMs,
        size: st.size,
        ...(tag ? { tag } : {}),
        ...(normalizedDigest ? { normalizedDigest } : {}),
      });
      return resolved.key;
    } catch {
      return undefined;
    }
  }

  private async updateAndScanFiles(
    input: ObserveToolResultReminderInput,
    now: number,
  ): Promise<string | undefined> {
    const workspaceRoot = input.workspaceRoot;
    if (!workspaceRoot) return undefined;

    const selfKey = await this.updateCurrentToolWatermark(input, workspaceRoot);
    if (this.trackedFiles.size === 0) return undefined;

    // Bash frequently runs formatters or codegen; always scan immediately after
    // Bash, while throttling rapid read/search bursts to sub-millisecond cost.
    const forceImmediateScan = input.toolName === "Bash";
    if (!forceImmediateScan && now - this.lastDiskScanAt < DISK_SCAN_COOLDOWN_MS) {
      return undefined;
    }
    this.lastDiskScanAt = now;

    const changed: string[] = [];
    for (const [key, entry] of [...this.trackedFiles.entries()]) {
      if (key === selfKey) continue;
      // If the current tool was a failed Edit on this exact path, Edit's own
      // error already reports the live tag mismatch; still refresh our
      // watermark so later unrelated tools do not repeat it.
      const isFailedCurrentEditTarget =
        !input.ok &&
        input.toolName === "Edit" &&
        typeof input.params?.path === "string" &&
        (await this.resolveWorkspaceFile(workspaceRoot, input.params.path))?.key === key;

      try {
        const st = await stat(entry.resolvedPath);
        if (!st.isFile()) {
          this.trackedFiles.delete(key);
          continue;
        }
        if (st.mtimeMs === entry.mtimeMs && st.size === entry.size) {
          continue;
        }
        if (st.size <= MAX_HASHABLE_REMINDER_FILE_BYTES) {
          const bytes = await readFile(entry.resolvedPath);
          const { tag: liveTag, digestHex } = normalizedHashDigest(bytes);
          const unchanged = entry.normalizedDigest
            ? digestHex === entry.normalizedDigest
            : Boolean(entry.tag && liveTag === entry.tag);
          if (unchanged) {
            this.trackedFiles.set(key, {
              ...entry,
              mtimeMs: st.mtimeMs,
              size: st.size,
              normalizedDigest: digestHex,
            });
            continue;
          }
          const previousTag = entry.tag;
          this.trackedFiles.set(key, {
            ...entry,
            mtimeMs: st.mtimeMs,
            size: st.size,
            tag: liveTag,
            normalizedDigest: digestHex,
          });
          if (!isFailedCurrentEditTarget) {
            changed.push(
              previousTag
                ? `${entry.displayPath} (tag ${previousTag} is stale)`
                : `${entry.displayPath} (modified)`,
            );
          }
        } else {
          this.trackedFiles.set(key, {
            ...entry,
            mtimeMs: st.mtimeMs,
            size: st.size,
            tag: undefined,
          });
          if (!isFailedCurrentEditTarget) {
            changed.push(`${entry.displayPath} (modified)`);
          }
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code === "ENOENT" || code === "ENOTDIR") {
          this.trackedFiles.delete(key);
          if (!isFailedCurrentEditTarget) {
            changed.push(`${entry.displayPath} (deleted)`);
          }
        }
      }
    }

    if (changed.length === 0) return undefined;
    const shown = changed.slice(0, 4).join(", ");
    const extra = changed.length > 4 ? ` (+${changed.length - 4} more)` : "";
    return `Disk change detected in tracked file(s): ${shown}${extra}. Read affected lines before editing.`;
  }

  private claimTodoDriftNote(mode: string): string | undefined {
    if (mode !== "agent" || !this.activeTodos) return undefined;
    this.toolCallsSinceTodoAnchor += 1;
    if (
      this.toolCallsSinceTodoAnchor < TODO_REMINDER_TOOL_INTERVAL ||
      this.todoRemindersThisTurn >= MAX_TODO_REMINDERS_PER_TURN
    ) {
      return undefined;
    }
    this.toolCallsSinceTodoAnchor = 0;
    this.todoRemindersThisTurn += 1;

    const { completed, total, inProgress, pending } = this.activeTodos;
    const parts: string[] = [`${completed}/${total} completed`];
    if (inProgress) {
      parts.push(`in progress: "${inProgress}"`);
    }
    if (pending.length > 0) {
      const preview = pending
        .slice(0, 2)
        .map((item) => `"${item}"`)
        .join(", ");
      const more = pending.length > 2 ? ` (+${pending.length - 2} more)` : "";
      parts.push(`pending: ${preview}${more}`);
    }
    return `Checklist reminder (${parts.join("; ")}). Update TodoWrite as steps finish.`;
  }
}
