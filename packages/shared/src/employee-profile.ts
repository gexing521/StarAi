// Legacy metadata for detecting retired profiles and displaying saved replies.
export const EMPLOYEE_AVATAR_TONES = [
  "cyan",
  "indigo",
  "violet",
  "emerald",
  "amber",
  "rose",
  "teal",
] as const;

export type EmployeeAvatarTone = (typeof EMPLOYEE_AVATAR_TONES)[number];

export const EMPLOYEE_PERMISSION_PRESETS = [
  "readonly",
  "edit",
  "auto",
] as const;

export type EmployeePermissionPreset =
  (typeof EMPLOYEE_PERMISSION_PRESETS)[number];

export type EmployeeKnowledgeSource = {
  /** Local file or directory path bound to this employee. */
  path: string;
  /** When true, content (up to budget) is injected directly into the employee's system prompt. */
  alwaysOn?: boolean;
  /** Optional display label; defaults to basename. */
  label?: string;
};

const SAFE_EMPLOYEE_AVATAR_FILENAME_RE =
  /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}\.(png|jpe?g|webp)$/i;

export function isSafeEmployeeAvatarFilename(
  value: unknown,
): value is string {
  return (
    typeof value === "string" &&
    SAFE_EMPLOYEE_AVATAR_FILENAME_RE.test(value.trim())
  );
}

export function normalizeEmployeeAvatarImage(
  value: unknown,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return SAFE_EMPLOYEE_AVATAR_FILENAME_RE.test(trimmed) ? trimmed : undefined;
}

export function employeeAvatarUrl(
  avatarImage: string | undefined | null,
): string | undefined {
  if (!avatarImage) return undefined;
  const trimmed = avatarImage.trim();
  if (!trimmed) return undefined;
  if (
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("blob:") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("pi-media://")
  ) {
    return trimmed;
  }
  if (!SAFE_EMPLOYEE_AVATAR_FILENAME_RE.test(trimmed)) return undefined;
  return `pi-media://employee-avatar/${encodeURIComponent(trimmed)}`;
}

const EMPLOYEE_MEMORY_TAG_OPEN = "<employee_memory";
const EMPLOYEE_MEMORY_BLOCK_RE =
  /<employee_memory(?:\s+([^>]*))?>([\s\S]*?)<\/employee_memory>/gi;
const EMPLOYEE_MEMORY_UNCLOSED_TAIL_RE =
  /<employee_memory(?:\s+[^>]*)?>[\s\S]*$/i;

function splitOutsideCodeFences(
  text: string,
): Array<{ text: string; inFence: boolean }> {
  const segments: Array<{ text: string; inFence: boolean }> = [];
  const fenceRe = /```[\s\S]*?```/g;
  let lastIndex = 0;
  for (const match of text.matchAll(fenceRe)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      segments.push({ text: text.slice(lastIndex, start), inFence: false });
    }
    segments.push({ text: match[0], inFence: true });
    lastIndex = start + match[0].length;
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), inFence: false });
  }
  return segments;
}

function stripIncompleteEmployeeMemoryTail(chunk: string): string {
  const unclosed = chunk.replace(EMPLOYEE_MEMORY_UNCLOSED_TAIL_RE, "");
  if (unclosed !== chunk) return unclosed;
  const lastLt = unclosed.lastIndexOf("<");
  if (lastLt === -1) return unclosed;
  const tail = unclosed.slice(lastLt).toLowerCase();
  if (
    tail.length > 0 &&
    tail.length <= EMPLOYEE_MEMORY_TAG_OPEN.length &&
    EMPLOYEE_MEMORY_TAG_OPEN.startsWith(tail)
  ) {
    return unclosed.slice(0, lastLt);
  }
  if (tail.startsWith(EMPLOYEE_MEMORY_TAG_OPEN)) {
    return unclosed.slice(0, lastLt);
  }
  return unclosed;
}

/**
 * Strip inline `<employee_memory>` blocks from an assistant message for display
 * or persistence. When `stripIncompleteTail` is true, also hides an in-progress
 * opening tag at the end of a streaming reply so raw markup never flickers.
 */
export function stripEmployeeMemoryTags(
  text: string,
  options?: { stripIncompleteTail?: boolean },
): string {
  if (!text || !text.includes("<")) return text;
  const segments = splitOutsideCodeFences(text);
  let changed = false;
  const rebuilt = segments
    .map((seg, index) => {
      if (seg.inFence) return seg.text;
      let next = seg.text.replace(EMPLOYEE_MEMORY_BLOCK_RE, () => {
        changed = true;
        return "";
      });
      if (options?.stripIncompleteTail && index === segments.length - 1) {
        const trimmedTail = stripIncompleteEmployeeMemoryTail(next);
        if (trimmedTail !== next) {
          changed = true;
          next = trimmedTail;
        }
      }
      return next;
    })
    .join("");
  if (!changed) return text;
  return rebuilt.replace(/\n{3,}/g, "\n\n").trimEnd();
}

/** Deterministic Aurora duotone accent derived from an employee id or name. */
export function defaultEmployeeAvatarTone(seed: string): EmployeeAvatarTone {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return EMPLOYEE_AVATAR_TONES[hash % EMPLOYEE_AVATAR_TONES.length]!;
}

/** Single-character monogram shown inside the employee's Aurora avatar. */
export function defaultEmployeeAvatarGlyph(
  displayName: string,
  fallbackId: string,
): string {
  const source = (displayName || fallbackId || "A").trim();
  const first = Array.from(source)[0] ?? "A";
  return /^[a-z]$/.test(first) ? first.toUpperCase() : first;
}

// Immutable portrait filenames for archived transcript snapshots.
const portraits = new Set([
  "starai-v1-chenmo-engineer.webp",
  "starai-v1-guchuan-board.webp",
  "starai-v1-jianglv-sound.webp",
  "starai-v1-linche-designer.webp",
  "starai-v1-luming-architect.webp",
  "starai-v1-luoyin-mv.webp",
  "starai-v1-luzhou-editor.webp",
  "starai-v1-moran-art.webp",
  "starai-v1-qifan-motion.webp",
  "starai-v1-shenyan-director.webp",
  "starai-v1-suhe-pm.webp",
  "starai-v1-tangli-pixel.webp",
  "starai-v1-wenxi-copywriter.webp",
  "starai-v1-xiazhi-writer.webp",
  "starai-v1-yinxing-video.webp",
  "starai-v1-zhouyan-researcher.webp",
]);

export function isBundledStarterPortrait(filename: string): boolean {
  return portraits.has(filename);
}

export function starterPortrait(id: string): string | undefined {
  const filename = "starai-v1-" + id + ".webp";
  return portraits.has(filename) ? filename : undefined;
}
