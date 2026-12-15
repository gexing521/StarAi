import {
  defaultEmployeeAvatarGlyph,
  defaultEmployeeAvatarTone,
  deriveEmployeePermissionPreset,
  isEmployeeAvatarTone,
  isEmployeePermissionPreset,
  MAX_EMPLOYEE_MCP_SERVERS,
  MAX_EMPLOYEE_SKILLS,
  normalizeStringTokenList,
  type EmployeeAvatarTone,
  type EmployeePermissionPreset,
  type EmployeeProfile,
} from "./employee-profile.js";
import {
  clampGroupMaxRounds,
  isGroupCollaborationMode,
  type GroupCollaborationMode,
} from "./group-chat.js";

export const EMPLOYEE_BUNDLE_FORMAT = "starai-team-bundle" as const;
export const EMPLOYEE_BUNDLE_VERSION = 1 as const;
export const MAX_EMPLOYEE_BUNDLE_BYTES = 20 * 1024 * 1024;
export const MAX_EMPLOYEE_BUNDLE_EMPLOYEES = 12;
export const MAX_EMPLOYEE_BUNDLE_KNOWLEDGE_FILES = 64;

export type EmployeeBundleKnowledgeEntry = {
  /** Safe relative path inside the bundle zip, e.g. `knowledge/<id>/guide.md`. */
  archivePath: string;
  label: string;
  alwaysOn?: boolean;
  sizeBytes?: number;
};

export type EmployeeBundleEntry = {
  id: string;
  displayName: string;
  role: string;
  category: string;
  avatarTone: EmployeeAvatarTone;
  avatarGlyph: string;
  description: string;
  permissionPreset: EmployeePermissionPreset;
  /** Portable model id hint (never carries provider credentials or internal secret ids). */
  modelHint?: string;
  thinkingLevel?: string;
  memoryEnabled?: boolean;
  skills?: string[];
  mcpServers?: string[];
  body: string;
  knowledgeFiles?: EmployeeBundleKnowledgeEntry[];
};

export type EmployeeBundleTeamTemplate = {
  name: string;
  mode: GroupCollaborationMode;
  memberIds: string[];
  leaderId?: string;
  maxRounds?: number;
  topic?: string;
};

export type EmployeeBundleManifest = {
  format: typeof EMPLOYEE_BUNDLE_FORMAT;
  version: typeof EMPLOYEE_BUNDLE_VERSION;
  exportedAt: string;
  employees: EmployeeBundleEntry[];
  team?: EmployeeBundleTeamTemplate;
};

export type EmployeeBundleImportPreview = {
  manifest: EmployeeBundleManifest;
  warnings: string[];
  elevatedPermissionIds: string[];
  totalKnowledgeBytes: number;
  existingIds: string[];
};

export type EmployeeBundleValidationResult =
  | { ok: true; manifest: EmployeeBundleManifest; warnings: string[] }
  | { ok: false; errors: string[] };

const SAFE_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Validate that a zip archive member path is strictly relative and free of traversal. */
export function validateBundleRelativePath(path: string): boolean {
  if (!path || typeof path !== "string") return false;
  if (path.includes("\0") || /[\r\n]/.test(path)) return false;
  const normalized = path.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return false;
  const segments = normalized.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) return false;
  return true;
}

/** Extract portable model id from `<provider>/<model>` or bare model id. */
export function portableModelHint(modelPin: string | undefined): string | undefined {
  const raw = modelPin?.trim();
  if (!raw) return undefined;
  const slash = raw.indexOf("/");
  if (slash > 0 && slash < raw.length - 1) {
    return raw.slice(slash + 1);
  }
  return raw;
}

/**
 * Produce a sanitized share entry for an employee.
 * Strips machine-specific absolute paths, internal provider IDs, and private memory.
 */
export function sanitizeEmployeeForExport(
  employee: EmployeeProfile,
  body: string,
  bundledKnowledge: readonly EmployeeBundleKnowledgeEntry[] = [],
): EmployeeBundleEntry {
  const safeKnowledge = bundledKnowledge.filter((item) =>
    validateBundleRelativePath(item.archivePath),
  );
  return {
    id: employee.id,
    displayName: employee.displayName,
    role: employee.role,
    category: employee.category,
    avatarTone: employee.avatarTone,
    avatarGlyph: employee.avatarGlyph,
    description: employee.description,
    permissionPreset: employee.permissionPreset,
    ...(portableModelHint(employee.model)
      ? { modelHint: portableModelHint(employee.model) }
      : {}),
    ...(employee.thinkingLevel ? { thinkingLevel: employee.thinkingLevel } : {}),
    memoryEnabled: employee.memoryEnabled,
    ...(employee.skills?.length ? { skills: [...employee.skills] } : {}),
    ...(employee.mcpServers?.length
      ? { mcpServers: [...employee.mcpServers] }
      : {}),
    body: body.trim(),
    ...(safeKnowledge.length ? { knowledgeFiles: safeKnowledge } : {}),
  };
}

export function validateEmployeeBundleManifest(
  raw: unknown,
): EmployeeBundleValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: ["Bundle manifest must be a JSON object."] };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== EMPLOYEE_BUNDLE_FORMAT) {
    errors.push(`Unsupported bundle format: ${String(obj.format ?? "missing")}.`);
  }
  if (obj.version !== EMPLOYEE_BUNDLE_VERSION) {
    errors.push(`Unsupported bundle version: ${String(obj.version ?? "missing")}.`);
  }
  if (!Array.isArray(obj.employees) || obj.employees.length === 0) {
    errors.push("Bundle must contain at least one employee.");
  }
  if (errors.length) return { ok: false, errors };

  const rawEmployees = obj.employees as unknown[];
  if (rawEmployees.length > MAX_EMPLOYEE_BUNDLE_EMPLOYEES) {
    errors.push(
      `Bundle contains too many employees (max ${MAX_EMPLOYEE_BUNDLE_EMPLOYEES}).`,
    );
    return { ok: false, errors };
  }

  const employees: EmployeeBundleEntry[] = [];
  const seenIds = new Set<string>();
  let totalKnowledgeCount = 0;

  for (let i = 0; i < rawEmployees.length; i += 1) {
    const item = rawEmployees[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      errors.push(`employees[${i}] must be an object.`);
      continue;
    }
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim().toLowerCase() : "";
    if (!SAFE_ID_RE.test(id)) {
      errors.push(`employees[${i}].id "${id}" is invalid.`);
      continue;
    }
    if (seenIds.has(id)) {
      errors.push(`Duplicate employee id "${id}" in bundle.`);
      continue;
    }
    seenIds.add(id);

    const body = typeof rec.body === "string" ? rec.body.trim() : "";
    if (!body) {
      errors.push(`employees[${i}] ("${id}") has an empty system prompt body.`);
      continue;
    }

    const displayName =
      typeof rec.displayName === "string" && rec.displayName.trim()
        ? rec.displayName.trim().slice(0, 40)
        : id;
    const role =
      typeof rec.role === "string" ? rec.role.trim().slice(0, 40) : "";
    const category =
      typeof rec.category === "string" && rec.category.trim()
        ? rec.category.trim().slice(0, 32)
        : "custom";
    const description =
      typeof rec.description === "string" && rec.description.trim()
        ? rec.description.trim().slice(0, 400)
        : role || displayName;
    const avatarTone = isEmployeeAvatarTone(rec.avatarTone)
      ? rec.avatarTone
      : defaultEmployeeAvatarTone(id);
    const avatarGlyph =
      typeof rec.avatarGlyph === "string" && rec.avatarGlyph.trim()
        ? Array.from(rec.avatarGlyph.trim())[0]!
        : defaultEmployeeAvatarGlyph(displayName, id);
    const permissionPreset = isEmployeePermissionPreset(rec.permissionPreset)
      ? rec.permissionPreset
      : deriveEmployeePermissionPreset(undefined);

    const knowledgeFiles: EmployeeBundleKnowledgeEntry[] = [];
    if (Array.isArray(rec.knowledgeFiles)) {
      for (const kf of rec.knowledgeFiles) {
        if (!kf || typeof kf !== "object" || Array.isArray(kf)) continue;
        const krec = kf as Record<string, unknown>;
        const archivePath =
          typeof krec.archivePath === "string" ? krec.archivePath.trim() : "";
        if (!validateBundleRelativePath(archivePath) || !archivePath.startsWith("knowledge/")) {
          errors.push(`Invalid bundled knowledge path "${archivePath}" for "${id}".`);
          continue;
        }
        totalKnowledgeCount += 1;
        if (totalKnowledgeCount > MAX_EMPLOYEE_BUNDLE_KNOWLEDGE_FILES) {
          errors.push(
            `Bundle exceeds maximum ${MAX_EMPLOYEE_BUNDLE_KNOWLEDGE_FILES} knowledge files.`,
          );
          break;
        }
        const label =
          typeof krec.label === "string" && krec.label.trim()
            ? krec.label.trim().slice(0, 80)
            : archivePath.split("/").pop() || archivePath;
        knowledgeFiles.push({
          archivePath,
          label,
          ...(krec.alwaysOn === true ? { alwaysOn: true } : {}),
          ...(typeof krec.sizeBytes === "number" && krec.sizeBytes >= 0
            ? { sizeBytes: Math.round(krec.sizeBytes) }
            : {}),
        });
      }
    }

    employees.push({
      id,
      displayName,
      role,
      category,
      avatarTone,
      avatarGlyph,
      description,
      permissionPreset,
      ...(typeof rec.modelHint === "string" && rec.modelHint.trim()
        ? { modelHint: rec.modelHint.trim().slice(0, 128) }
        : {}),
      ...(typeof rec.thinkingLevel === "string" && rec.thinkingLevel.trim()
        ? { thinkingLevel: rec.thinkingLevel.trim() }
        : {}),
      memoryEnabled: rec.memoryEnabled === true,
      ...(Array.isArray(rec.skills)
        ? { skills: normalizeStringTokenList(rec.skills as string[], MAX_EMPLOYEE_SKILLS) }
        : {}),
      ...(Array.isArray(rec.mcpServers)
        ? {
            mcpServers: normalizeStringTokenList(
              rec.mcpServers as string[],
              MAX_EMPLOYEE_MCP_SERVERS,
            ),
          }
        : {}),
      body,
      ...(knowledgeFiles.length ? { knowledgeFiles } : {}),
    });
  }

  let team: EmployeeBundleTeamTemplate | undefined;
  if (obj.team && typeof obj.team === "object" && !Array.isArray(obj.team)) {
    const trec = obj.team as Record<string, unknown>;
    const memberIds = Array.isArray(trec.memberIds)
      ? (trec.memberIds as unknown[])
          .filter((id): id is string => typeof id === "string" && seenIds.has(id.trim().toLowerCase()))
          .map((id) => id.trim().toLowerCase())
      : [];
    if (memberIds.length >= 2) {
      team = {
        name:
          typeof trec.name === "string" && trec.name.trim()
            ? trec.name.trim().slice(0, 80)
            : "Imported Team",
        mode: isGroupCollaborationMode(trec.mode) ? trec.mode : "discuss",
        memberIds,
        ...(typeof trec.leaderId === "string" &&
        memberIds.includes(trec.leaderId.trim().toLowerCase())
          ? { leaderId: trec.leaderId.trim().toLowerCase() }
          : { leaderId: memberIds[0] }),
        maxRounds: clampGroupMaxRounds(trec.maxRounds),
        ...(typeof trec.topic === "string" && trec.topic.trim()
          ? { topic: trec.topic.trim().slice(0, 500) }
          : {}),
      };
    } else {
      warnings.push("Team template skipped because fewer than 2 valid member IDs matched.");
    }
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    manifest: {
      format: EMPLOYEE_BUNDLE_FORMAT,
      version: EMPLOYEE_BUNDLE_VERSION,
      exportedAt:
        typeof obj.exportedAt === "string" && obj.exportedAt.trim()
          ? obj.exportedAt.trim()
          : new Date().toISOString(),
      employees,
      ...(team ? { team } : {}),
    },
    warnings,
  };
}

/** Employees in a bundle requesting write/auto permissions require explicit confirmation. */
export function employeeBundleElevatedPermissionIds(
  manifest: EmployeeBundleManifest,
): string[] {
  return manifest.employees
    .filter((entry) => entry.permissionPreset !== "readonly")
    .map((entry) => entry.id);
}
