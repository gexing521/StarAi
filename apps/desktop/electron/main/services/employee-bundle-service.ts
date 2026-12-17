import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import {
  TextReader,
  TextWriter,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
  type FileEntry,
} from "@zip.js/zip.js/index-native.js";
import {
  EMPLOYEE_BUNDLE_FORMAT,
  EMPLOYEE_BUNDLE_VERSION,
  MAX_EMPLOYEE_BUNDLE_BYTES,
  MAX_EMPLOYEE_BUNDLE_EMPLOYEES,
  MAX_EMPLOYEE_BUNDLE_KNOWLEDGE_FILES,
  employeeBundleElevatedPermissionIds,
  starterPortrait,
  toolsForEmployeePermissionPreset,
  sanitizeEmployeeForExport,
  validateBundleRelativePath,
  validateEmployeeBundleManifest,
  type EmployeeBundleEntry,
  type EmployeeBundleImportPreview,
  type EmployeeBundleKnowledgeEntry,
  type EmployeeBundleManifest,
  type EmployeeBundleTeamTemplate,
  type EmployeeKnowledgeSource,
  type EmployeePermissionPreset,
  type EmployeeProfile,
  type UserSubagentInput,
} from "@pi-desktop/shared";

const SKIP_EXPORT_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "out",
  ".next",
  "__pycache__",
  ".venv",
]);

const SENSITIVE_FILENAME_RE =
  /^(?:\.env(?:\..+)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|credentials\.json|secrets?\.(?:json|ya?ml|toml))$/i;
const SENSITIVE_EXT_RE = /\.(?:pem|key|p12|pfx|jks|keystore)$/i;

export type ExportableEmployee = {
  profile: EmployeeProfile;
  body: string;
};

export type ExportEmployeeBundleOptions = {
  employees: readonly ExportableEmployee[];
  team?: EmployeeBundleTeamTemplate;
  includeKnowledge?: boolean;
  outputPath: string;
};

export type ExportEmployeeBundleResult = {
  outputPath: string;
  employeeCount: number;
  knowledgeFileCount: number;
  totalBytes: number;
  skippedFiles: string[];
  manifest: EmployeeBundleManifest;
};

export type AvailableModelDescriptor = {
  providerId: string;
  modelId: string;
};

export type ImportBundlePlanOptions = {
  approvedElevatedIds?: readonly string[];
  conflictStrategy?: "rename" | "overwrite";
  existingEmployeeIds?: readonly string[];
  modelOverrides?: Record<string, string | undefined>;
  availableModels?: readonly AvailableModelDescriptor[];
  knowledgeBaseDir?: string;
};

export type PlannedImportedEmployee = {
  sourceId: string;
  targetId: string;
  overwrite: boolean;
  downgradedPermission: boolean;
  input: UserSubagentInput;
};

function isSensitiveFilename(name: string): boolean {
  return SENSITIVE_FILENAME_RE.test(name) || SENSITIVE_EXT_RE.test(name);
}

function safeArchiveSegment(raw: string): string {
  const cleaned = raw
    .replace(/\\/g, "/")
    .split("/")
    .filter((seg) => seg && seg !== "." && seg !== "..")
    .map((seg) => seg.replace(/[<>:"|?*\0]/g, "_"))
    .join("/");
  return cleaned || "file";
}

function collectKnowledgeFilesForEmployee(
  employee: EmployeeProfile,
  budget: { remainingBytes: number; remainingFiles: number },
  skippedFiles: string[],
): Array<{ entry: EmployeeBundleKnowledgeEntry; diskPath: string }> {
  const collected: Array<{ entry: EmployeeBundleKnowledgeEntry; diskPath: string }> = [];
  const usedArchivePaths = new Set<string>();

  for (const source of employee.knowledgeSources ?? []) {
    if (budget.remainingFiles <= 0 || budget.remainingBytes <= 0) break;
    let realRoot: string;
    try {
      realRoot = realpathSync(source.path);
    } catch {
      skippedFiles.push(`${source.path} (missing)`);
      continue;
    }

    const rootStat = statSync(realRoot);
    const rootPrefix = rootStat.isDirectory()
      ? realRoot.endsWith(sep)
        ? realRoot
        : `${realRoot}${sep}`
      : "";

    const visit = (currentPath: string, depth: number) => {
      if (budget.remainingFiles <= 0 || budget.remainingBytes <= 0 || depth > 8) return;
      let ls;
      try {
        ls = lstatSync(currentPath);
      } catch {
        return;
      }
      if (ls.isSymbolicLink()) {
        // Never follow symlinks when exporting shareable bundles.
        skippedFiles.push(`${currentPath} (symlink skipped)`);
        return;
      }
      if (ls.isDirectory()) {
        const name = basename(currentPath);
        if (depth > 0 && SKIP_EXPORT_DIRS.has(name)) return;
        let children: string[];
        try {
          children = readdirSync(currentPath);
        } catch {
          return;
        }
        for (const child of children) {
          visit(join(currentPath, child), depth + 1);
        }
        return;
      }
      if (!ls.isFile()) return;
      const realFile = realpathSync(currentPath);
      if (rootPrefix && !realFile.startsWith(rootPrefix)) return;
      const fileName = basename(realFile);
      if (isSensitiveFilename(fileName)) {
        skippedFiles.push(`${fileName} (sensitive file stripped)`);
        return;
      }
      if (ls.size > budget.remainingBytes) {
        skippedFiles.push(`${fileName} (exceeds 20MB bundle limit)`);
        return;
      }
      const rel = rootStat.isFile()
        ? fileName
        : safeArchiveSegment(relative(realRoot, realFile));
      let archivePath = `knowledge/${employee.id}/${rel}`;
      if (usedArchivePaths.has(archivePath)) {
        archivePath = `knowledge/${employee.id}/${usedArchivePaths.size + 1}-${rel}`;
      }
      if (!validateBundleRelativePath(archivePath)) {
        skippedFiles.push(`${fileName} (unsafe archive path)`);
        return;
      }
      usedArchivePaths.add(archivePath);
      budget.remainingBytes -= ls.size;
      budget.remainingFiles -= 1;
      collected.push({
        diskPath: realFile,
        entry: {
          archivePath,
          label: rootStat.isFile() ? source.label || fileName : rel,
          alwaysOn: source.alwaysOn === true ? true : undefined,
          sizeBytes: ls.size,
        },
      });
    };

    visit(realRoot, 0);
  }

  return collected;
}

export async function exportEmployeeBundle(
  options: ExportEmployeeBundleOptions,
): Promise<ExportEmployeeBundleResult> {
  if (!options.employees.length) {
    throw new Error("At least one employee is required to export a bundle");
  }
  if (options.employees.length > MAX_EMPLOYEE_BUNDLE_EMPLOYEES) {
    throw new Error(`Cannot export more than ${MAX_EMPLOYEE_BUNDLE_EMPLOYEES} employees`);
  }

  const skippedFiles: string[] = [];
  const budget = {
    remainingBytes: MAX_EMPLOYEE_BUNDLE_BYTES,
    remainingFiles: MAX_EMPLOYEE_BUNDLE_KNOWLEDGE_FILES,
  };

  const manifestEmployees: EmployeeBundleEntry[] = [];
  const knowledgePayload: Array<{ archivePath: string; diskPath: string }> = [];

  for (const item of options.employees) {
    const knowledgeItems = options.includeKnowledge
      ? collectKnowledgeFilesForEmployee(item.profile, budget, skippedFiles)
      : [];
    manifestEmployees.push(
      sanitizeEmployeeForExport(
        item.profile,
        item.body,
        knowledgeItems.map((k) => k.entry),
      ),
    );
    for (const k of knowledgeItems) {
      knowledgePayload.push({ archivePath: k.entry.archivePath, diskPath: k.diskPath });
    }
  }

  const manifest: EmployeeBundleManifest = {
    format: EMPLOYEE_BUNDLE_FORMAT,
    version: EMPLOYEE_BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    employees: manifestEmployees,
    ...(options.team ? { team: options.team } : {}),
  };

  const writer = new ZipWriter(new Uint8ArrayWriter(), {
    useWebWorkers: false,
    useCompressionStream: true,
  });
  try {
    await writer.add("manifest.json", new TextReader(JSON.stringify(manifest, null, 2)));
    for (const emp of manifestEmployees) {
      const doc = `# ${emp.displayName} (${emp.role})\n\n${emp.description}\n\n---\n\n${emp.body}\n`;
      await writer.add(`employees/${emp.id}.md`, new TextReader(doc));
    }
    for (const item of knowledgePayload) {
      const bytes = new Uint8Array(readFileSync(item.diskPath));
      await writer.add(item.archivePath, new Uint8ArrayReader(bytes));
    }
    const archiveBytes = await writer.close();
    mkdirSync(dirname(options.outputPath), { recursive: true });
    writeFileSync(options.outputPath, archiveBytes);
    return {
      outputPath: options.outputPath,
      employeeCount: manifestEmployees.length,
      knowledgeFileCount: knowledgePayload.length,
      totalBytes: archiveBytes.byteLength,
      skippedFiles,
      manifest,
    };
  } catch (error) {
    await writer.close().catch(() => {});
    throw error;
  }
}

async function readZipEntriesSafe(
  zipPath: string,
): Promise<{ reader: ZipReader<Uint8Array>; entries: Map<string, FileEntry>; totalUncompressed: number }> {
  const bytes = new Uint8Array(readFileSync(zipPath));
  const reader = new ZipReader(new Uint8ArrayReader(bytes), {
    useWebWorkers: false,
    useCompressionStream: true,
    checkSignature: true,
    checkOverlappingEntry: true,
  });
  const entries = new Map<string, FileEntry>();
  let totalUncompressed = 0;
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      if (entry.directory) continue;
      if (entry.encrypted) {
        throw new Error("Encrypted bundles are not supported");
      }
      if (!validateBundleRelativePath(entry.filename)) {
        throw new Error(`Unsafe archive path rejected: ${entry.filename}`);
      }
      if (entries.has(entry.filename)) {
        throw new Error(`Duplicate archive entry rejected: ${entry.filename}`);
      }
      totalUncompressed += entry.uncompressedSize;
      if (totalUncompressed > MAX_EMPLOYEE_BUNDLE_BYTES + 2 * 1024 * 1024) {
        throw new Error("Bundle exceeds maximum allowed uncompressed size (20 MB)");
      }
      entries.set(entry.filename, entry);
    }
    return { reader, entries, totalUncompressed };
  } catch (error) {
    await reader.close().catch(() => {});
    throw error;
  }
}

export async function previewEmployeeBundle(
  zipPath: string,
  existingEmployeeIds: readonly string[] = [],
): Promise<EmployeeBundleImportPreview> {
  const { reader, entries } = await readZipEntriesSafe(zipPath);
  try {
    const manifestEntry = entries.get("manifest.json");
    if (!manifestEntry) {
      throw new Error("Bundle is missing manifest.json");
    }
    const rawText = await manifestEntry.getData(new TextWriter());
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new Error("manifest.json is not valid JSON");
    }
    const validation = validateEmployeeBundleManifest(parsed);
    if (!validation.ok) {
      throw new Error(`Invalid employee bundle: ${validation.errors.join("; ")}`);
    }

    const warnings = [...validation.warnings];
    let totalKnowledgeBytes = 0;

    for (const emp of validation.manifest.employees) {
      for (const kf of emp.knowledgeFiles ?? []) {
        const zipFile = entries.get(kf.archivePath);
        if (!zipFile) {
          warnings.push(`Missing bundled knowledge file: ${kf.archivePath}`);
          continue;
        }
        kf.sizeBytes = zipFile.uncompressedSize;
        totalKnowledgeBytes += zipFile.uncompressedSize;
      }
    }

    const existingSet = new Set(existingEmployeeIds);
    const existingIds = validation.manifest.employees
      .map((e) => e.id)
      .filter((id) => existingSet.has(id));

    return {
      manifest: validation.manifest,
      warnings,
      elevatedPermissionIds: employeeBundleElevatedPermissionIds(validation.manifest),
      totalKnowledgeBytes,
      existingIds,
    };
  } finally {
    await reader.close().catch(() => {});
  }
}

export function employeeKnowledgeBaseDir(overrideBaseDir?: string): string {
  return overrideBaseDir || join(homedir(), ".agents", "employee-knowledge");
}

function allocateUniqueId(baseId: string, taken: Set<string>): string {
  if (!taken.has(baseId)) {
    taken.add(baseId);
    return baseId;
  }
  for (let suffix = 2; suffix < 999; suffix += 1) {
    const candidate = `${baseId.slice(0, 35)}-${suffix}`;
    if (!taken.has(candidate)) {
      taken.add(candidate);
      return candidate;
    }
  }
  const fallback = `${baseId.slice(0, 30)}-${Date.now().toString(36).slice(-6)}`;
  taken.add(fallback);
  return fallback;
}

function resolveImportedModelPin(
  modelHint: string | undefined,
  overridePin: string | undefined,
  availableModels: readonly AvailableModelDescriptor[] | undefined,
): string | undefined {
  if (overridePin !== undefined) {
    const clean = overridePin.trim();
    return clean || undefined;
  }
  const hint = modelHint?.trim().toLowerCase();
  if (!hint || !availableModels?.length) return undefined;
  const exact = availableModels.find(
    (m) => m.modelId.toLowerCase() === hint || `${m.providerId}/${m.modelId}`.toLowerCase() === hint,
  );
  if (exact) return `${exact.providerId}/${exact.modelId}`;
  const partial = availableModels.find((m) => m.modelId.toLowerCase().includes(hint));
  return partial ? `${partial.providerId}/${partial.modelId}` : undefined;
}

export async function prepareEmployeeBundleImport(
  zipPath: string,
  options: ImportBundlePlanOptions = {},
): Promise<{
  preview: EmployeeBundleImportPreview;
  planned: PlannedImportedEmployee[];
  idMap: Record<string, string>;
}> {
  const existingSet = new Set(options.existingEmployeeIds ?? []);
  const preview = await previewEmployeeBundle(zipPath, options.existingEmployeeIds);
  const approvedSet = new Set(options.approvedElevatedIds ?? []);
  const conflictStrategy = options.conflictStrategy ?? "rename";
  const takenIds = new Set(existingSet);
  const idMap: Record<string, string> = {};

  const { reader, entries } = await readZipEntriesSafe(zipPath);
  const baseKnowledgeDir = resolve(employeeKnowledgeBaseDir(options.knowledgeBaseDir));
  const planned: PlannedImportedEmployee[] = [];

  try {
    for (const emp of preview.manifest.employees) {
      const exists = existingSet.has(emp.id);
      const overwrite = exists && conflictStrategy === "overwrite";
      const targetId = overwrite ? emp.id : allocateUniqueId(emp.id, takenIds);
      idMap[emp.id] = targetId;

      // Extract bundled knowledge files safely under ~/.agents/employee-knowledge/<targetId>/
      const extractedSources: EmployeeKnowledgeSource[] = [];
      const empKnowledgeDir = resolve(baseKnowledgeDir, targetId);
      const empKnowledgePrefix = `${empKnowledgeDir}${sep}`;

      for (const kf of emp.knowledgeFiles ?? []) {
        const zipEntry = entries.get(kf.archivePath);
        if (!zipEntry || !validateBundleRelativePath(kf.archivePath)) continue;
        // Strip leading `knowledge/<sourceId>/` prefix if present so paths stay tidy.
        const relInside = kf.archivePath.replace(/^knowledge\/[^/]+\//, "");
        if (!validateBundleRelativePath(relInside)) continue;
        const destPath = resolve(empKnowledgeDir, relInside);
        if (!destPath.startsWith(empKnowledgePrefix)) {
          throw new Error(`Zip extraction path escape rejected: ${kf.archivePath}`);
        }
        mkdirSync(dirname(destPath), { recursive: true });
        const contentBytes = await zipEntry.getData(new Uint8ArrayWriter());
        writeFileSync(destPath, contentBytes);
        extractedSources.push({
          path: destPath,
          label: kf.label || basename(destPath),
          alwaysOn: kf.alwaysOn === true ? true : undefined,
        });
      }

      // Enforce permission downgrade unless explicitly approved by user.
      const isElevated = emp.permissionPreset === "edit" || emp.permissionPreset === "auto";
      const downgradedPermission = isElevated && !approvedSet.has(emp.id);
      const effectivePreset: EmployeePermissionPreset = downgradedPermission
        ? "readonly"
        : emp.permissionPreset;

      const resolvedModel = resolveImportedModelPin(
        emp.modelHint,
        options.modelOverrides?.[emp.id],
        options.availableModels,
      );

      const input: UserSubagentInput = {
        id: targetId,
        name: targetId,
        displayName: emp.displayName,
        role: emp.role,
        category: emp.category,
        avatarTone: emp.avatarTone,
        avatarGlyph: emp.avatarGlyph,
        ...(targetId !== emp.id ? { avatarImage: starterPortrait(emp.id) } : {}),
        description: emp.description,
        body: emp.body,
        tools: [...toolsForEmployeePermissionPreset(effectivePreset)],
        permissionPreset: effectivePreset,
        ...(resolvedModel ? { model: resolvedModel } : {}),
        ...(emp.thinkingLevel ? { thinkingLevel: emp.thinkingLevel as UserSubagentInput["thinkingLevel"] } : {}),
        knowledgeSources: extractedSources,
        memoryEnabled: emp.memoryEnabled === true,
        ...(emp.skills?.length ? { skills: emp.skills } : {}),
        ...(emp.mcpServers?.length ? { mcpServers: emp.mcpServers } : {}),
      };

      planned.push({
        sourceId: emp.id,
        targetId,
        overwrite,
        downgradedPermission,
        input,
      });
    }

    return { preview, planned, idMap };
  } finally {
    await reader.close().catch(() => {});
  }
}
