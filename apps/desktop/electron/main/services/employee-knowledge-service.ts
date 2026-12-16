import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join, relative, sep } from "node:path";
import type {
  DocumentFormat,
  EmployeeKnowledgeSource,
  GroupKnowledgeCitation,
} from "@pi-desktop/shared";
import { parseDocument, type Block, type Preview } from "../../../src/lib/documents/parse.ts";

export const MAX_ALWAYS_ON_KNOWLEDGE_BYTES = 8 * 1024;
export const MAX_EMPLOYEE_MEMORY_BYTES = 16 * 1024;
const MAX_NODE_SEARCH_HITS = 25;
const MAX_NODE_READ_CHARS = 16_000;
const MAX_BINARY_DOC_BYTES = 12 * 1024 * 1024;
const MAX_INDEX_FILES = 500;
const SAFE_EMPLOYEE_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "out",
  ".next",
  "__pycache__",
  ".venv",
]);

const OFFICE_EXT_TO_FORMAT: Record<string, Exclude<DocumentFormat, "md" | "pdf">> = {
  ".docx": "docx",
  ".xlsx": "xlsx",
  ".pptx": "pptx",
  ".csv": "csv",
  ".tsv": "tsv",
};

export type KnowledgeHostClient = {
  call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
};

export type KnowledgeIndexEntry = {
  path: string;
  label: string;
  sizeBytes: number;
  extension: string;
  root: string;
};

export type KnowledgeSearchHit = {
  path: string;
  label: string;
  line: number;
  excerpt: string;
};

export type KnowledgeReadFileResult = {
  path: string;
  label: string;
  content: string;
  truncated: boolean;
  startLine: number;
  endLine: number;
};

export type AlwaysOnKnowledgeResult = {
  text: string;
  bytesUsed: number;
  truncated: boolean;
  citations: GroupKnowledgeCitation[];
};

export type EmployeeMemoryRecord = {
  employeeId: string;
  path: string;
  content: string;
  updatedAt?: string;
};

function normalizeSourceList(
  sources: readonly (EmployeeKnowledgeSource | string)[],
): EmployeeKnowledgeSource[] {
  const out: EmployeeKnowledgeSource[] = [];
  const seen = new Set<string>();
  for (const item of sources) {
    const rawPath = typeof item === "string" ? item : item?.path;
    const trimmed = typeof rawPath === "string" ? rawPath.trim() : "";
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    if (typeof item === "string") {
      out.push({ path: trimmed, label: basename(trimmed) || trimmed });
    } else {
      out.push({
        path: trimmed,
        label: item.label?.trim() || basename(trimmed) || trimmed,
        alwaysOn: item.alwaysOn === true,
      });
    }
  }
  return out;
}

type CanonicalRoot = {
  raw: string;
  real: string;
  isFile: boolean;
  label: string;
  alwaysOn: boolean;
};

function resolveCanonicalRoots(
  sources: readonly (EmployeeKnowledgeSource | string)[],
): { roots: CanonicalRoot[]; missingRoots: string[] } {
  const normalized = normalizeSourceList(sources);
  const roots: CanonicalRoot[] = [];
  const missingRoots: string[] = [];
  const seenReal = new Set<string>();

  for (const src of normalized) {
    try {
      const real = realpathSync(src.path);
      if (seenReal.has(real)) continue;
      const st = statSync(real);
      seenReal.add(real);
      roots.push({
        raw: src.path,
        real,
        isFile: st.isFile(),
        label: src.label || basename(real) || real,
        alwaysOn: src.alwaysOn === true,
      });
    } catch {
      missingRoots.push(src.path);
    }
  }
  return { roots, missingRoots };
}

function isRealPathWithinRoots(candidateReal: string, roots: readonly CanonicalRoot[]): CanonicalRoot | null {
  for (const root of roots) {
    if (root.isFile) {
      if (candidateReal === root.real) return root;
    } else if (
      candidateReal === root.real ||
      candidateReal.startsWith(root.real.endsWith(sep) ? root.real : `${root.real}${sep}`)
    ) {
      return root;
    }
  }
  return null;
}

function assertRealPathWithinRoots(
  filePath: string,
  roots: readonly CanonicalRoot[],
): { realPath: string; matchedRoot: CanonicalRoot } {
  const realPath = realpathSync(filePath);
  const matchedRoot = isRealPathWithinRoots(realPath, roots);
  if (!matchedRoot) {
    throw new Error(`Knowledge path escapes bound sources: ${filePath}`);
  }
  return { realPath, matchedRoot };
}

function displayLabelForFile(realPath: string, root: CanonicalRoot): string {
  if (realPath === root.real) return root.label || basename(realPath);
  const rel = relative(root.real, realPath).split(sep).join("/");
  return rel || basename(realPath);
}

function blocksToPlainText(blocks: readonly Block[]): string {
  const lines: string[] = [];
  for (const block of blocks) {
    if (block.kind === "paragraph") {
      const line = block.runs.map((r) => r.text).join("").trim();
      if (line) lines.push(line);
    } else if (block.kind === "table") {
      for (const row of block.rows) {
        const joined = row.map((cell) => cell.trim()).join(" | ").trim();
        if (joined) lines.push(joined);
      }
    }
  }
  return lines.join("\n");
}

function previewToPlainText(preview: Preview): string {
  if (preview.kind === "word") {
    return blocksToPlainText(preview.blocks);
  }
  if (preview.kind === "slides") {
    return preview.slides
      .map((slide, idx) => `--- Slide ${idx + 1} ---\n${blocksToPlainText(slide)}`)
      .join("\n\n");
  }
  return preview.sheets
    .map((sheet) => {
      const header = `--- Sheet: ${sheet.name} ---`;
      const rows = sheet.rows.slice(0, 500).map((row) => row.join(" | "));
      return `${header}\n${rows.join("\n")}`;
    })
    .join("\n\n");
}

async function extractPdfPlainText(bytes: Uint8Array): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loadingTask = pdfjs.getDocument({
    data: bytes,
    useSystemFonts: true,
    disableFontFace: true,
  });
  const doc = await loadingTask.promise;
  try {
    const pages: string[] = [];
    const maxPages = Math.min(doc.numPages, 60);
    for (let i = 1; i <= maxPages; i += 1) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ("str" in item && typeof item.str === "string" ? item.str : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      if (text) pages.push(`[Page ${i}]\n${text}`);
    }
    return pages.join("\n\n");
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
}

function isDocumentExtension(ext: string): boolean {
  return ext === ".pdf" || ext in OFFICE_EXT_TO_FORMAT;
}

export async function extractReadableTextFromFile(realPath: string): Promise<string> {
  const st = statSync(realPath);
  const ext = extname(realPath).toLowerCase();

  if (ext in OFFICE_EXT_TO_FORMAT) {
    if (st.size > MAX_BINARY_DOC_BYTES) {
      throw new Error(`Document exceeds ${MAX_BINARY_DOC_BYTES} byte limit`);
    }
    const bytes = new Uint8Array(readFileSync(realPath));
    const format = OFFICE_EXT_TO_FORMAT[ext];
    const parsed = await parseDocument(format, bytes);
    return previewToPlainText(parsed);
  }

  if (ext === ".pdf") {
    if (st.size > MAX_BINARY_DOC_BYTES) {
      throw new Error(`PDF exceeds ${MAX_BINARY_DOC_BYTES} byte limit`);
    }
    const bytes = new Uint8Array(readFileSync(realPath));
    return extractPdfPlainText(bytes);
  }

  const raw = readFileSync(realPath);
  if (raw.subarray(0, Math.min(raw.length, 4096)).includes(0)) {
    throw new Error(`Binary file cannot be read as text: ${basename(realPath)}`);
  }
  return raw.toString("utf8");
}

function walkCanonicalEntries(roots: readonly CanonicalRoot[]): KnowledgeIndexEntry[] {
  const entries: KnowledgeIndexEntry[] = [];
  const seen = new Set<string>();

  const visit = (dirOrFile: string, root: CanonicalRoot, depth: number) => {
    if (entries.length >= MAX_INDEX_FILES || depth > 12) return;
    let lstat;
    try {
      lstat = lstatSync(dirOrFile);
    } catch {
      return;
    }
    if (lstat.isSymbolicLink()) {
      let resolved: string;
      try {
        resolved = realpathSync(dirOrFile);
      } catch {
        return;
      }
      if (!isRealPathWithinRoots(resolved, roots)) return;
      dirOrFile = resolved;
      try {
        lstat = statSync(dirOrFile);
      } catch {
        return;
      }
    }
    if (lstat.isFile()) {
      let realFile: string;
      try {
        realFile = realpathSync(dirOrFile);
      } catch {
        return;
      }
      if (seen.has(realFile) || !isRealPathWithinRoots(realFile, roots)) return;
      seen.add(realFile);
      entries.push({
        path: realFile,
        label: displayLabelForFile(realFile, root),
        sizeBytes: lstat.size,
        extension: extname(realFile).toLowerCase().replace(/^\./, ""),
        root: root.real,
      });
      return;
    }
    if (lstat.isDirectory()) {
      let names: string[];
      try {
        names = readdirSync(dirOrFile);
      } catch {
        return;
      }
      for (const name of names) {
        if (entries.length >= MAX_INDEX_FILES) break;
        if (SKIP_DIRS.has(name)) continue;
        visit(join(dirOrFile, name), root, depth + 1);
      }
    }
  };

  for (const root of roots) {
    visit(root.real, root, 0);
  }
  return entries;
}

export async function indexEmployeeKnowledge(
  sources: readonly (EmployeeKnowledgeSource | string)[],
  host?: KnowledgeHostClient | null,
): Promise<{ entries: KnowledgeIndexEntry[]; totalBytes: number; missingRoots: string[] }> {
  const { roots, missingRoots } = resolveCanonicalRoots(sources);
  if (roots.length === 0) {
    return { entries: [], totalBytes: 0, missingRoots };
  }

  let entries: KnowledgeIndexEntry[] = [];
  if (host) {
    try {
      const res = await host.call<{ entries?: KnowledgeIndexEntry[] }>("employee.knowledgeIndex", {
        roots: roots.map((r) => r.real),
      });
      entries = Array.isArray(res?.entries) ? res.entries : [];
    } catch {
      entries = walkCanonicalEntries(roots);
    }
  } else {
    entries = walkCanonicalEntries(roots);
  }

  const totalBytes = entries.reduce((sum, item) => sum + (item.sizeBytes || 0), 0);
  return { entries, totalBytes, missingRoots };
}

export async function loadEmployeeAlwaysOnKnowledge(
  sources: readonly EmployeeKnowledgeSource[],
  maxBytes = MAX_ALWAYS_ON_KNOWLEDGE_BYTES,
): Promise<AlwaysOnKnowledgeResult> {
  const alwaysOnSources = normalizeSourceList(sources).filter((s) => s.alwaysOn);
  if (alwaysOnSources.length === 0) {
    return { text: "", bytesUsed: 0, truncated: false, citations: [] };
  }
  const { roots } = resolveCanonicalRoots(alwaysOnSources);
  const files = walkCanonicalEntries(roots);
  const sections: string[] = [];
  const citations: GroupKnowledgeCitation[] = [];
  let bytesUsed = 0;
  let truncated = false;

  for (const entry of files) {
    if (bytesUsed >= maxBytes) {
      truncated = true;
      break;
    }
    try {
      const content = await extractReadableTextFromFile(entry.path);
      const trimmed = content.trim();
      if (!trimmed) continue;
      const header = `### ${entry.label}\n`;
      const remaining = maxBytes - bytesUsed;
      const headerBytes = Buffer.byteLength(header, "utf8");
      if (remaining <= headerBytes + 16) {
        truncated = true;
        break;
      }
      const allowedBodyBytes = remaining - headerBytes;
      let snippet = trimmed;
      if (Buffer.byteLength(snippet, "utf8") > allowedBodyBytes) {
        snippet = Buffer.from(snippet, "utf8").subarray(0, allowedBodyBytes).toString("utf8");
        snippet = `${snippet.replace(/\uFFFD+$/, "")}\n…[truncated]`;
        truncated = true;
      }
      const chunk = `${header}${snippet}`;
      bytesUsed += Buffer.byteLength(chunk, "utf8");
      sections.push(chunk);
      citations.push({ path: entry.path, label: entry.label, locator: "always-on" });
    } catch {
      // Skip unreadable or binary files in always-on directories.
    }
  }

  return {
    text: sections.join("\n\n"),
    bytesUsed,
    truncated,
    citations,
  };
}

export async function searchEmployeeKnowledge(
  sources: readonly (EmployeeKnowledgeSource | string)[],
  query: string,
  opts: { limit?: number } = {},
  host?: KnowledgeHostClient | null,
): Promise<{ hits: KnowledgeSearchHit[]; citations: GroupKnowledgeCitation[] }> {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) return { hits: [], citations: [] };
  const limit = Math.min(Math.max(opts.limit ?? 15, 1), MAX_NODE_SEARCH_HITS);
  const { roots } = resolveCanonicalRoots(sources);
  if (roots.length === 0) return { hits: [], citations: [] };

  const hits: KnowledgeSearchHit[] = [];
  const needle = trimmedQuery.toLowerCase();

  // 1. Text/code search via host-core when available, else bounded Node scan.
  if (host) {
    try {
      const res = await host.call<{ hits?: KnowledgeSearchHit[] }>("employee.knowledgeSearch", {
        roots: roots.map((r) => r.real),
        query: trimmedQuery,
        limit,
      });
      if (Array.isArray(res?.hits)) {
        hits.push(...res.hits.slice(0, limit));
      }
    } catch {
      // Fall through to Node fallback below.
    }
  }

  const entries = walkCanonicalEntries(roots);
  const searchedPaths = new Set(hits.map((h) => h.path));

  for (const entry of entries) {
    if (hits.length >= limit) break;
    const ext = `.${entry.extension}`;
    const shouldScanInNode = !host || isDocumentExtension(ext);
    if (!shouldScanInNode || searchedPaths.has(entry.path)) continue;
    try {
      const content = await extractReadableTextFromFile(entry.path);
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length && hits.length < limit; i += 1) {
        if (lines[i].toLowerCase().includes(needle)) {
          hits.push({
            path: entry.path,
            label: entry.label,
            line: i + 1,
            excerpt: lines[i].trim().slice(0, 240),
          });
        }
      }
    } catch {
      // Ignore unreadable binary files.
    }
  }

  const citations = deduplicateCitations(
    hits.map((hit) => ({
      path: hit.path,
      label: hit.label,
      locator: `L${hit.line}`,
    })),
  );
  return { hits: hits.slice(0, limit), citations };
}

export async function readEmployeeKnowledgeFile(
  sources: readonly (EmployeeKnowledgeSource | string)[],
  filePath: string,
  opts: { startLine?: number; maxLines?: number } = {},
  host?: KnowledgeHostClient | null,
): Promise<{ file: KnowledgeReadFileResult; citation: GroupKnowledgeCitation }> {
  const { roots } = resolveCanonicalRoots(sources);
  if (roots.length === 0) {
    throw new Error("No bound knowledge sources configured");
  }
  const { realPath, matchedRoot } = assertRealPathWithinRoots(filePath, roots);
  const ext = extname(realPath).toLowerCase();
  const label = displayLabelForFile(realPath, matchedRoot);
  const startLine = Math.max(1, Math.floor(opts.startLine ?? 1));
  const maxLines = Math.min(Math.max(Math.floor(opts.maxLines ?? 200), 1), 600);

  if (host && !isDocumentExtension(ext)) {
    const res = await host.call<{ file?: KnowledgeReadFileResult }>("employee.knowledgeRead", {
      roots: roots.map((r) => r.real),
      path: realPath,
      startLine,
      maxLines,
    });
    if (res?.file) {
      return {
        file: res.file,
        citation: {
          path: res.file.path,
          label: res.file.label,
          locator: `L${res.file.startLine}-${res.file.endLine}`,
        },
      };
    }
  }

  const rawText = await extractReadableTextFromFile(realPath);
  const lines = rawText.split(/\r?\n/);
  const slice = lines.slice(startLine - 1, startLine - 1 + maxLines);
  let content = slice.join("\n");
  let truncated = startLine - 1 + slice.length < lines.length;
  if (content.length > MAX_NODE_READ_CHARS) {
    content = content.slice(0, MAX_NODE_READ_CHARS);
    truncated = true;
  }
  const endLine = startLine + Math.max(0, slice.length - 1);
  const file: KnowledgeReadFileResult = {
    path: realPath,
    label,
    content,
    truncated,
    startLine,
    endLine,
  };
  return {
    file,
    citation: {
      path: realPath,
      label,
      locator: `L${startLine}-${endLine}`,
    },
  };
}

export function deduplicateCitations(
  citations: readonly GroupKnowledgeCitation[],
): GroupKnowledgeCitation[] {
  const out: GroupKnowledgeCitation[] = [];
  const seen = new Set<string>();
  for (const item of citations) {
    const key = `${item.path}|${item.locator ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= 12) break;
  }
  return out;
}

// --- Isolated per-employee Markdown memory -----------------------------------

export function employeeMemoryBaseDir(overrideBaseDir?: string): string {
  return overrideBaseDir || join(homedir(), ".agents", "employee-memory");
}

function assertSafeEmployeeId(employeeId: string): string {
  const clean = employeeId.trim().toLowerCase();
  if (!SAFE_EMPLOYEE_ID_RE.test(clean)) {
    throw new Error(`Invalid employee id for memory: ${employeeId}`);
  }
  return clean;
}

export function getEmployeeMemory(
  employeeId: string,
  overrideBaseDir?: string,
): EmployeeMemoryRecord {
  const id = assertSafeEmployeeId(employeeId);
  const filePath = join(employeeMemoryBaseDir(overrideBaseDir), id, "MEMORY.md");
  if (!existsSync(filePath)) {
    return { employeeId: id, path: filePath, content: "" };
  }
  const st = statSync(filePath);
  const content = readFileSync(filePath, "utf8");
  return {
    employeeId: id,
    path: filePath,
    content,
    updatedAt: st.mtime.toISOString(),
  };
}

export function saveEmployeeMemory(
  employeeId: string,
  content: string,
  overrideBaseDir?: string,
): EmployeeMemoryRecord {
  const id = assertSafeEmployeeId(employeeId);
  const dir = join(employeeMemoryBaseDir(overrideBaseDir), id);
  const filePath = join(dir, "MEMORY.md");
  mkdirSync(dir, { recursive: true });
  let trimmed = content;
  if (Buffer.byteLength(trimmed, "utf8") > MAX_EMPLOYEE_MEMORY_BYTES) {
    trimmed = Buffer.from(trimmed, "utf8")
      .subarray(0, MAX_EMPLOYEE_MEMORY_BYTES)
      .toString("utf8")
      .replace(/\uFFFD+$/, "");
  }
  writeFileSync(filePath, trimmed, "utf8");
  const st = statSync(filePath);
  return {
    employeeId: id,
    path: filePath,
    content: trimmed,
    updatedAt: st.mtime.toISOString(),
  };
}

export function appendEmployeeMemory(
  employeeId: string,
  note: string,
  overrideBaseDir?: string,
): EmployeeMemoryRecord {
  const cleanNote = note.trim();
  const current = getEmployeeMemory(employeeId, overrideBaseDir);
  if (!cleanNote) return current;
  return applyEmployeeMemoryIteration(
    employeeId,
    { additions: [cleanNote] },
    overrideBaseDir,
  ).record;
}

function normalizeMemoryComparisonKey(line: string): string {
  return line
    .trim()
    .replace(/^[-*•]\s+/, "")
    .replace(/^\[\d{4}-\d{2}-\d{2}\]\s*/, "")
    .replace(/[。.;；!！?？]+$/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function isMemoryBulletLine(line: string): boolean {
  return /^\s*[-*•]\s+\S/.test(line);
}

export type EmployeeMemoryIterationResult = {
  record: EmployeeMemoryRecord;
  added: number;
  removed: number;
  changed: boolean;
};

/**
 * Incrementally merge newly extracted memory notes and forget-directives into
 * an employee's isolated `MEMORY.md` with deduplication and oldest-first
 * rotation under `MAX_EMPLOYEE_MEMORY_BYTES`.
 */
export function applyEmployeeMemoryIteration(
  employeeId: string,
  directives: {
    additions?: readonly string[];
    removals?: readonly string[];
  },
  overrideBaseDir?: string,
): EmployeeMemoryIterationResult {
  const current = getEmployeeMemory(employeeId, overrideBaseDir);
  const removals = (directives.removals ?? [])
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length >= 2);
  const additions = (directives.additions ?? [])
    .map((item) =>
      item
        .replace(/[\r\n]+/g, " ")
        .trim()
        .replace(/^[-*•]\s+/, "")
        .replace(/^\[\d{4}-\d{2}-\d{2}\]\s*/, "")
        .trim(),
    )
    .filter((item) => item.length >= 2);

  if (!removals.length && !additions.length) {
    return { record: current, added: 0, removed: 0, changed: false };
  }

  let lines = current.content.trim()
    ? current.content.replace(/\r\n/g, "\n").trimEnd().split("\n")
    : [];

  let removed = 0;
  if (removals.length && lines.length) {
    const kept: string[] = [];
    for (const line of lines) {
      if (isMemoryBulletLine(line)) {
        const key = normalizeMemoryComparisonKey(line);
        if (removals.some((needle) => key.includes(needle))) {
          removed += 1;
          continue;
        }
      }
      kept.push(line);
    }
    lines = kept;
  }

  const existingKeys = new Set(
    lines
      .filter((line) => isMemoryBulletLine(line))
      .map((line) => normalizeMemoryComparisonKey(line))
      .filter(Boolean),
  );

  const stamp = new Date().toISOString().slice(0, 10);
  let added = 0;
  if (additions.length) {
    if (lines.length === 0) {
      lines = ["# 员工专属记忆", ""];
    }
    for (const note of additions) {
      const key = normalizeMemoryComparisonKey(note);
      if (!key || existingKeys.has(key)) continue;
      existingKeys.add(key);
      lines.push(`- [${stamp}] ${note}`);
      added += 1;
    }
  }

  if (added === 0 && removed === 0) {
    return { record: current, added: 0, removed: 0, changed: false };
  }

  // Rotate oldest bullet entries from the top if the file exceeds the 16 KB cap
  // so fresh iterated memories are always retained cleanly line-by-line.
  while (
    Buffer.byteLength(`${lines.join("\n")}\n`, "utf8") > MAX_EMPLOYEE_MEMORY_BYTES
  ) {
    const oldestBulletIdx = lines.findIndex((line) => isMemoryBulletLine(line));
    if (oldestBulletIdx === -1) break;
    lines.splice(oldestBulletIdx, 1);
  }

  const nextContent = `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
  const record = saveEmployeeMemory(employeeId, nextContent, overrideBaseDir);
  return { record, added, removed, changed: true };
}
