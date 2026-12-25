import { documentFormat } from "@pi-desktop/shared";

export type FileViewCategory =
  | "csv"
  | "tsv"
  | "workbook"
  | "markdown"
  | "json"
  | "svg"
  | "html"
  | "document"
  | "image"
  | "video"
  | "audio"
  | "code";

export type FileDualMode = "rich" | "source";

const VIDEO_EXTS = new Set(["mp4", "m4v", "mov", "webm", "mkv"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "m4a", "ogg", "flac", "aac", "opus"]);
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico"]);
const JSON_EXTS = new Set(["json", "jsonc", "json5", "jsonl", "ndjson"]);
const HTML_EXTS = new Set(["html", "htm", "xhtml"]);
const CODE_EXTS = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "css", "scss", "sass", "less",
  "rs", "py", "go", "rb", "sh", "zsh", "bash", "ps1", "bat", "yml", "yaml",
  "toml", "sql", "swift", "kt", "java", "c", "h", "cpp", "hpp", "cs", "php",
  "lua", "r", "vue", "svelte", "astro", "xml", "ini", "cfg", "conf", "env",
  "graphql", "gql", "proto", "prisma", "diff", "patch", "dockerfile",
]);

export function fileExtension(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const leaf = normalized.split("/").pop() ?? "";
  const dot = leaf.lastIndexOf(".");
  return dot > 0 ? leaf.slice(dot + 1).toLowerCase() : "";
}

export function classifyFileView(path: string, mimeType?: string): FileViewCategory {
  const ext = fileExtension(path);
  const declared = typeof mimeType === "string" ? mimeType.split(";", 1)[0].trim().toLowerCase() : "";
  const doc = documentFormat(path, mimeType);
  if (doc === "csv") return "csv";
  if (doc === "tsv") return "tsv";
  if (doc === "xlsx") return "workbook";
  if (doc === "md" || ext === "mdx") return "markdown";
  if (doc === "pdf" || doc === "docx" || doc === "pptx") return "document";
  if (ext === "svg" || declared === "image/svg+xml") return "svg";
  if (HTML_EXTS.has(ext) || declared === "text/html") return "html";
  if (JSON_EXTS.has(ext) || declared === "application/json") return "json";
  if (IMAGE_EXTS.has(ext) || (!ext && declared.startsWith("image/"))) return "image";
  if (VIDEO_EXTS.has(ext) || (!ext && declared.startsWith("video/"))) return "video";
  if (AUDIO_EXTS.has(ext) || (!ext && declared.startsWith("audio/"))) return "audio";
  return "code";
}

export function supportsDualMode(category: FileViewCategory): boolean {
  return (
    category === "csv" ||
    category === "tsv" ||
    category === "markdown" ||
    category === "json" ||
    category === "svg"
  );
}

export function isCodeExtension(path: string): boolean {
  const ext = fileExtension(path);
  return CODE_EXTS.has(ext) || JSON_EXTS.has(ext);
}

export type BreadcrumbSegment = {
  label: string;
  /** Workspace-relative directory path for clickable ancestor browsing when inside project. */
  workspaceDir?: string;
  isLast: boolean;
};

/**
 * Split POSIX, Windows, UNC, or workspace-relative file paths into clean
 * breadcrumb segments for the file viewer header.
 */
export function buildBreadcrumbSegments(
  filePath: string,
  workspaceRoot: string | null,
): BreadcrumbSegment[] {
  const trimmed = filePath.trim();
  if (!trimmed) return [];
  const isUnc = trimmed.startsWith("\\\\");
  const normalized = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  const isAbsolute =
    normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized) || isUnc;
  const parts = normalized.split("/").filter(Boolean);
  if (!parts.length) return [{ label: trimmed, isLast: true }];

  const insideWorkspace = Boolean(workspaceRoot && !isAbsolute && !normalized.startsWith("attachments/"));
  return parts.map((part, index) => {
    const isLast = index === parts.length - 1;
    const workspaceDir = insideWorkspace && !isLast ? parts.slice(0, index + 1).join("/") : undefined;
    return {
      label: part,
      ...(workspaceDir ? { workspaceDir } : {}),
      isLast,
    };
  });
}

export type TextSearchMatch = {
  line: number;
  start: number;
  end: number;
};

export function findTextSearchMatches(
  lines: readonly string[],
  query: string,
  cap = 2000,
): TextSearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const matches: TextSearchMatch[] = [];
  for (let i = 0; i < lines.length; i++) {
    const hay = lines[i].toLowerCase();
    let offset = 0;
    while (offset <= hay.length - needle.length) {
      const idx = hay.indexOf(needle, offset);
      if (idx === -1) break;
      matches.push({ line: i + 1, start: idx, end: idx + needle.length });
      if (matches.length >= cap) return matches;
      offset = idx + Math.max(1, needle.length);
    }
  }
  return matches;
}

/** Strip line/block comments and trailing commas from JSONC while preserving strings. */
function sanitizeJsonc(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      } else if (ch === "\n") {
        out += "\n";
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    out += ch;
  }

  // Strip trailing commas outside strings.
  let cleaned = "";
  inString = false;
  escaped = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (inString) {
      cleaned += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === "}" || out[j] === "]") continue;
    }
    cleaned += ch;
  }
  return cleaned;
}

export type ParsedJsonResult =
  | { ok: true; value: unknown; isJsonl: boolean }
  | { ok: false; error: string };

export function parseStructuredJson(content: string, path: string): ParsedJsonResult {
  const ext = fileExtension(path);
  const trimmed = content.replace(/^\uFEFF/, "").trim();
  if (!trimmed) return { ok: false, error: "Empty document" };

  if (ext === "jsonl" || ext === "ndjson") {
    const records: unknown[] = [];
    const lines = trimmed.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        records.push(JSON.parse(line));
      } catch (error) {
        return {
          ok: false,
          error: `Line ${i + 1}: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    return { ok: true, value: records, isJsonl: true };
  }

  try {
    return { ok: true, value: JSON.parse(trimmed), isJsonl: false };
  } catch (firstError) {
    if (ext === "jsonc" || ext === "json5" || /\/\/|\/\*|,\s*[}\]]/.test(trimmed)) {
      try {
        return { ok: true, value: JSON.parse(sanitizeJsonc(trimmed)), isJsonl: false };
      } catch (secondError) {
        return {
          ok: false,
          error: secondError instanceof Error ? secondError.message : String(secondError),
        };
      }
    }
    return {
      ok: false,
      error: firstError instanceof Error ? firstError.message : String(firstError),
    };
  }
}

const NUMERIC_CELL_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?%?$/;

export function isNumericColumn(rows: readonly string[][], col: number, startRow = 1): boolean {
  let seen = 0;
  const maxCheck = Math.min(rows.length, startRow + 200);
  for (let i = startRow; i < maxCheck; i++) {
    const raw = (rows[i]?.[col] ?? "").trim();
    if (!raw) continue;
    const normalized = raw.replace(/,/g, "");
    if (!NUMERIC_CELL_RE.test(normalized)) return false;
    seen++;
  }
  return seen > 0;
}

export function sortTableBodyRows(
  bodyRows: readonly string[][],
  col: number,
  direction: "asc" | "desc",
  numeric: boolean,
): string[][] {
  const factor = direction === "asc" ? 1 : -1;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  return [...bodyRows].sort((a, b) => {
    const va = (a[col] ?? "").trim();
    const vb = (b[col] ?? "").trim();
    if (!va && !vb) return 0;
    if (!va) return 1;
    if (!vb) return -1;
    if (numeric) {
      const na = Number(va.replace(/[,%]/g, ""));
      const nb = Number(vb.replace(/[,%]/g, ""));
      if (Number.isFinite(na) && Number.isFinite(nb)) {
        return (na - nb) * factor;
      }
    }
    return collator.compare(va, vb) * factor;
  });
}

export function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
