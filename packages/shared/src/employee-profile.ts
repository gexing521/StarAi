import {
  DEFAULT_SUBAGENT_TOOLS,
  SUBAGENT_MUTATING_TOOLS,
  type SubagentDefinition,
  type SubagentSource,
} from "./subagent-definition.js";
import type { UserSubagentRecord } from "./types/capabilities.js";
import { starterForProfile, starterPortrait } from "./employee-presets.js";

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

export const EMPLOYEE_ALWAYS_ON_KNOWLEDGE_MAX_BYTES = 8 * 1024;
export const MAX_EMPLOYEE_KNOWLEDGE_SOURCES = 32;
export const MAX_EMPLOYEE_SKILLS = 32;
export const MAX_EMPLOYEE_MCP_SERVERS = 16;

export type EmployeeKnowledgeSource = {
  /** Local file or directory path bound to this employee. */
  path: string;
  /** When true, content (up to budget) is injected directly into the employee's system prompt. */
  alwaysOn?: boolean;
  /** Optional display label; defaults to basename. */
  label?: string;
};

export const EMPLOYEE_AVATAR_STYLES = [
  "default",
  "illustration",
  "realistic",
  "3d",
  "anime",
] as const;

export type EmployeeAvatarStyle = (typeof EMPLOYEE_AVATAR_STYLES)[number];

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

// --- Zero-extra-call inline employee memory tag helpers ----------------------

const EMPLOYEE_MEMORY_TAG_OPEN = "<employee_memory";
const EMPLOYEE_MEMORY_BLOCK_RE =
  /<employee_memory(?:\s+([^>]*))?>([\s\S]*?)<\/employee_memory>/gi;
const EMPLOYEE_MEMORY_UNCLOSED_TAIL_RE =
  /<employee_memory(?:\s+[^>]*)?>[\s\S]*$/i;
const EMPLOYEE_MEMORY_SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:password|passwd|api[_-]?key|access[_-]?token|secret[_-]?key)\s*[:=]\s*\S{4,}/i,
];

export type ExtractedEmployeeMemoryDirectives = {
  cleanedText: string;
  additions: string[];
  removals: string[];
  hasDirectives: boolean;
};

function looksLikeMemorySecret(note: string): boolean {
  return EMPLOYEE_MEMORY_SECRET_PATTERNS.some((re) => re.test(note));
}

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

/**
 * Extract `<employee_memory>` add/forget directives emitted at the end of an
 * employee's reply without making any extra LLM call. Rejects obvious secrets.
 */
export function extractEmployeeMemoryDirectives(
  text: string,
): ExtractedEmployeeMemoryDirectives {
  if (!text || !text.includes("<")) {
    return { cleanedText: text, additions: [], removals: [], hasDirectives: false };
  }
  const additions: string[] = [];
  const removals: string[] = [];
  let hasDirectives = false;

  const segments = splitOutsideCodeFences(text);
  const rebuilt = segments
    .map((seg) => {
      if (seg.inFence) return seg.text;
      return seg.text.replace(
        EMPLOYEE_MEMORY_BLOCK_RE,
        (_full, attrs: string | undefined, body: string | undefined) => {
          hasDirectives = true;
          const attrText = (attrs ?? "").toLowerCase();
          const isForget =
            /\baction\s*=\s*["']?(?:forget|delete|remove)["']?/.test(attrText);
          const lines = (body ?? "")
            .split(/\r?\n/)
            .map((line) =>
              line
                .trim()
                .replace(/^[-*•]\s+/, "")
                .replace(/^\[\d{4}-\d{2}-\d{2}\]\s*/, "")
                .trim(),
            )
            .filter(Boolean);
          for (const line of lines) {
            if (isForget) {
              if (line.length >= 2 && removals.length < 4) {
                removals.push(line.slice(0, 120));
              }
            } else if (
              line.length >= 2 &&
              !looksLikeMemorySecret(line) &&
              additions.length < 8
            ) {
              additions.push(line.slice(0, 240));
            }
          }
          return "";
        },
      );
    })
    .join("");

  const cleanedText = hasDirectives
    ? rebuilt.replace(/\n{3,}/g, "\n\n").trimEnd()
    : text;

  return { cleanedText, additions, removals, hasDirectives };
}

export type EmployeeProfileMeta = {
  displayName?: string;
  role?: string;
  category?: string;
  avatarTone?: EmployeeAvatarTone;
  avatarGlyph?: string;
  avatarImage?: string;
  permissionPreset?: EmployeePermissionPreset;
  knowledgeSources?: EmployeeKnowledgeSource[];
  memoryEnabled?: boolean;
  skills?: string[];
  mcpServers?: string[];
};

export type EmployeeProfile = {
  id: string;
  name: string;
  displayName: string;
  role: string;
  category: string;
  avatarTone: EmployeeAvatarTone;
  avatarGlyph: string;
  avatarImage?: string;
  description: string;
  permissionPreset: EmployeePermissionPreset;
  tools: string[];
  model?: string;
  fallbackModels?: string[];
  thinkingLevel?: UserSubagentRecord["thinkingLevel"];
  maxTokens?: number;
  knowledgeSources: EmployeeKnowledgeSource[];
  memoryEnabled: boolean;
  skills: string[];
  mcpServers: string[];
  /** Optional explicit group discipline grants so custom job titles are not forced read-only. */
  groupDisciplines?: Array<"document" | "code" | "writing" | "shell" | "images" | "video" | "audio">;
  enabled: boolean;
  source: SubagentSource;
  path?: string;
  updatedAt?: string;
};

export function isEmployeeAvatarTone(
  value: unknown,
): value is EmployeeAvatarTone {
  return (
    typeof value === "string" &&
    (EMPLOYEE_AVATAR_TONES as readonly string[]).includes(value)
  );
}

export function isEmployeePermissionPreset(
  value: unknown,
): value is EmployeePermissionPreset {
  return (
    typeof value === "string" &&
    (EMPLOYEE_PERMISSION_PRESETS as readonly string[]).includes(value)
  );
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

export function toolsForEmployeePermissionPreset(
  preset: EmployeePermissionPreset,
): string[] {
  if (preset === "readonly") return [...DEFAULT_SUBAGENT_TOOLS];
  if (preset === "edit") return ["Read", "Glob", "Grep", "Edit", "Write"];
  return ["Read", "Glob", "Grep", "Edit", "Write", "Bash", "BrowserPreview"];
}

export function deriveEmployeePermissionPreset(
  tools: readonly string[] | undefined,
  explicit?: EmployeePermissionPreset,
): EmployeePermissionPreset {
  if (explicit && isEmployeePermissionPreset(explicit)) return explicit;
  const list = tools ?? [];
  if (list.includes("inherit") || list.includes("Bash")) return "auto";
  if (list.includes("Edit") || list.includes("Write")) return "edit";
  return "readonly";
}

export function employeeCanMutate(
  employee: Pick<EmployeeProfile, "permissionPreset" | "tools">,
): boolean {
  if (employee.permissionPreset !== "readonly") return true;
  return employee.tools.some(
    (tool) =>
      tool === "inherit" ||
      (SUBAGENT_MUTATING_TOOLS as readonly string[]).includes(tool),
  );
}

export function normalizeEmployeeKnowledgeSources(
  input: readonly (string | EmployeeKnowledgeSource)[] | undefined,
): EmployeeKnowledgeSource[] {
  if (!input?.length) return [];
  const seen = new Set<string>();
  const result: EmployeeKnowledgeSource[] = [];
  for (const raw of input) {
    const entry: EmployeeKnowledgeSource =
      typeof raw === "string" ? { path: raw } : raw;
    const trimmedPath = typeof entry?.path === "string" ? entry.path.trim() : "";
    if (!trimmedPath || trimmedPath.includes("\0") || seen.has(trimmedPath)) {
      continue;
    }
    seen.add(trimmedPath);
    const label =
      typeof entry.label === "string" && entry.label.trim()
        ? entry.label.trim().slice(0, 80)
        : undefined;
    result.push({
      path: trimmedPath,
      ...(entry.alwaysOn ? { alwaysOn: true } : {}),
      ...(label ? { label } : {}),
    });
    if (result.length >= MAX_EMPLOYEE_KNOWLEDGE_SOURCES) break;
  }
  return result;
}

export function normalizeStringTokenList(
  input: readonly string[] | undefined,
  limit: number,
): string[] {
  if (!input?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    const trimmed = typeof item === "string" ? item.trim() : "";
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= limit) break;
  }
  return out;
}

export function knowledgeSourceLabel(source: EmployeeKnowledgeSource): string {
  if (source.label?.trim()) return source.label.trim();
  const cleaned = source.path.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = cleaned.split("/");
  return parts[parts.length - 1] || source.path;
}

/**
 * Upgrade any persisted UserSubagentRecord (including legacy records written
 * before employee metadata existed) into a normalized EmployeeProfile.
 */
export function employeeProfileFromSubagentRecord(
  record: UserSubagentRecord,
): EmployeeProfile {
  const displayName = record.displayName?.trim() || record.name || record.id;
  const avatarTone = isEmployeeAvatarTone(record.avatarTone)
    ? record.avatarTone
    : defaultEmployeeAvatarTone(record.id || displayName);
  const avatarGlyph =
    record.avatarGlyph?.trim() ||
    defaultEmployeeAvatarGlyph(displayName, record.id);
  const avatarImage = normalizeEmployeeAvatarImage(record.avatarImage) ?? (starterForProfile(record) && starterPortrait(record.id));
  const permissionPreset = deriveEmployeePermissionPreset(
    record.tools,
    record.permissionPreset,
  );
  return {
    id: record.id,
    name: record.name,
    displayName,
    role: record.role?.trim() || "",
    category: record.category?.trim() || "custom",
    avatarTone,
    avatarGlyph,
    ...(avatarImage ? { avatarImage } : {}),
    description: record.description,
    permissionPreset,
    tools: record.tools.length ? [...record.tools] : [...DEFAULT_SUBAGENT_TOOLS],
    ...(record.model ? { model: record.model } : {}),
    ...(record.fallbackModels?.length
      ? { fallbackModels: [...record.fallbackModels] }
      : {}),
    ...(record.thinkingLevel ? { thinkingLevel: record.thinkingLevel } : {}),
    ...(record.maxTokens !== undefined ? { maxTokens: record.maxTokens } : {}),
    knowledgeSources: normalizeEmployeeKnowledgeSources(record.knowledgeSources),
    memoryEnabled: record.memoryEnabled === true,
    skills: normalizeStringTokenList(record.skills, MAX_EMPLOYEE_SKILLS),
    mcpServers: normalizeStringTokenList(
      record.mcpServers,
      MAX_EMPLOYEE_MCP_SERVERS,
    ),
    enabled: record.enabled,
    source: "user",
    path: record.path,
    updatedAt: record.updatedAt,
  };
}

export function employeeProfileFromDefinition(
  definition: SubagentDefinition,
  enabled = true,
): EmployeeProfile {
  const displayName = definition.displayName?.trim() || definition.name;
  const avatarTone = isEmployeeAvatarTone(definition.avatarTone)
    ? definition.avatarTone
    : defaultEmployeeAvatarTone(definition.name);
  const avatarGlyph =
    definition.avatarGlyph?.trim() ||
    defaultEmployeeAvatarGlyph(displayName, definition.name);
  const avatarImage = normalizeEmployeeAvatarImage(definition.avatarImage) ?? (starterForProfile(definition) && starterPortrait(definition.name));
  const tools = definition.inheritTools
    ? ["inherit", ...definition.tools]
    : [...definition.tools];
  const permissionPreset = deriveEmployeePermissionPreset(
    tools,
    definition.permissionPreset,
  );
  return {
    id: definition.name,
    name: definition.name,
    displayName,
    role: definition.role?.trim() || "",
    category: definition.category?.trim() || "builtin",
    avatarTone,
    avatarGlyph,
    ...(avatarImage ? { avatarImage } : {}),
    description: definition.description,
    permissionPreset,
    tools,
    ...(definition.model
      ? { model: `${definition.model.providerId}/${definition.model.modelId}` }
      : {}),
    ...(definition.fallbackModels?.length
      ? {
          fallbackModels: definition.fallbackModels.map(
            (m) => `${m.providerId}/${m.modelId}`,
          ),
        }
      : {}),
    ...(definition.thinkingLevel
      ? { thinkingLevel: definition.thinkingLevel }
      : {}),
    ...(definition.maxTokens !== undefined
      ? { maxTokens: definition.maxTokens }
      : {}),
    knowledgeSources: normalizeEmployeeKnowledgeSources(
      definition.knowledgeSources,
    ),
    memoryEnabled: definition.memoryEnabled === true,
    skills: normalizeStringTokenList(definition.skills, MAX_EMPLOYEE_SKILLS),
    mcpServers: normalizeStringTokenList(
      definition.mcpServers,
      MAX_EMPLOYEE_MCP_SERVERS,
    ),
    enabled,
    source: definition.source,
    ...(definition.filePath ? { path: definition.filePath } : {}),
  };
}
