import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  APP_VERSION,
  EMPLOYEE_STARTER_PRESETS,
  effectiveStarterBody,
  starterPortrait,
  toolsForEmployeePermissionPreset,
  type EmployeeStarterPreset,
  type UserSubagentRecord,
} from "@pi-desktop/shared";
import { starterEmployeeInput } from "../../../common/starter-employee-input";
import type { HostProcess } from "../host-process";
import type { Logger } from "../logger";

type ReadProfile = { subagent: UserSubagentRecord | null; body: string };

function matchesDefault(record: UserSubagentRecord, preset: EmployeeStarterPreset, body: string) {
  const permission = record.permissionPreset;
  if (effectiveStarterBody(preset.id, body).trim() !== preset.body ||
      record.model || record.fallbackModels?.length || record.maxTokens ||
      record.skills?.length || record.mcpServers?.length || record.knowledgeSources?.length ||
      (record.avatarImage && record.avatarImage !== starterPortrait(preset.id)) ||
      !permission || !isDeepStrictEqual(record.tools, toolsForEmployeePermissionPreset(permission))) return false;
  return ["zh-CN", "en"].some(locale => {
    const original = starterEmployeeInput(preset, locale);
    const fields = ["name", "displayName", "role", "description", "category", "avatarGlyph", "avatarTone"] as const;
    return fields.every(key => record[key] === original[key]);
  });
}

// The old installer also issued receipts for pre-existing IDs. Require evidence
// from the document itself before claiming a profile or replacing its permissions.
function isManaged(record: UserSubagentRecord, preset: EmployeeStarterPreset, body: string, installed: boolean) {
  if (record.id !== preset.id || record.name !== preset.id || !record.updatedAt ||
      (record.scope && record.scope.mode !== "global")) return false;
  return (installed && record.avatarImage === starterPortrait(preset.id)) || matchesDefault(record, preset, body);
}

async function refreshStarter(
  host: Pick<HostProcess, "call">, preset: EmployeeStarterPreset, locale: string,
  installed: boolean, remaining: () => number,
): Promise<boolean> {
  const id = preset.id;
  const read = () => host.call<ReadProfile>("agents.read", { id }, remaining());
  const { subagent, body } = await read();
  if (!subagent || !isManaged(subagent, preset, body, installed)) return false;
  const input = starterEmployeeInput(preset, locale);
  await host.call("agents.update", {
    id,
    subagent: {
      ...input, enabled: true, model: "", fallbackModels: [], maxTokens: 0,
      skills: [], mcpServers: [], expectedBody: body, ifUnchangedStarter: subagent.updatedAt,
    },
  }, remaining());
  // A raced or noncanonical document can cause Host to return the old record.
  // Acknowledge the release only after re-reading the applied content.
  const result = await read();
  const saved = result.subagent;
  if (!saved?.enabled || saved.id !== id || result.body.trim() !== preset.body ||
      saved.model || saved.fallbackModels?.length || saved.maxTokens ||
      saved.thinkingLevel !== preset.thinkingLevel || saved.permissionPreset !== preset.permissionPreset ||
      saved.displayName !== input.displayName || !isDeepStrictEqual(saved.tools, input.tools)) {
    throw new Error("Starter profile changed during setup");
  }
  return true;
}

/** Replace owned starters once per release. Restart never undoes a user's edit or deletion. */
export async function seedStarterEmployees(
  host: Pick<HostProcess, "call">,
  dataDir: string,
  locale: string,
  logger: Logger,
): Promise<void> {
  const capabilities = join(dataDir, "agent-capabilities");
  const receipts = join(capabilities, "starter-employees-v1");
  const revision = join(capabilities, "starter-employee-content-v2", APP_VERSION);
  await Promise.all([receipts, revision].map(dir => mkdir(dir, { recursive: true })));
  const [installed, synced] = await Promise.all([receipts, revision].map(dir => readdir(dir)));
  const pending = EMPLOYEE_STARTER_PRESETS.filter(({ id }) => !synced.includes(id));
  if (!pending.length) return;

  const deadline = Date.now() + 3000;
  const remaining = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new Error("Starter employee setup timed out");
    return ms;
  };
  const { subagents } = await host.call<{ subagents: UserSubagentRecord[] }>("agents.list", {}, remaining());
  const existing = new Set(subagents.map(record => record.id));
  for (const preset of pending) {
    const { id } = preset;
    const owned = installed.includes(id);
    try {
      if (existing.has(id)) {
        if (!await refreshStarter(host, preset, locale, owned, remaining)) continue;
      } else if (owned) {
        // Keep the original receipt as a tombstone for intentional deletions.
        await mkdir(join(revision, id), { recursive: true });
        continue;
      } else {
        const { subagent } = await host.call<{ subagent: UserSubagentRecord }>(
          "agents.create", { subagent: starterEmployeeInput(preset, locale) }, remaining(),
        );
        if (subagent.id !== id) throw new Error("Unexpected employee ID");
      }
      if (!owned) await mkdir(join(receipts, id), { recursive: true });
      await mkdir(join(revision, id), { recursive: true });
    } catch {
      logger.app("runtime", "warn", `Starter employee pending: ${id}`);
    }
  }
}
