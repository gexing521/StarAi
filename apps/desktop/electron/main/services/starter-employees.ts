import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  effectiveStarterBody, EMPLOYEE_STARTER_PRESETS, type EmployeeStarterPreset, type UserSubagentRecord,
  toolsForEmployeePermissionPreset,
} from "@pi-desktop/shared";
import { starterEmployeeInput } from "../../../common/starter-employee-input";
import type { HostProcess } from "../host-process";
import type { Logger } from "../logger";

const previousMedium = new Set(["chenmo-engineer", "linche-designer", "wenxi-copywriter"]);

function matchesPreviousStarter(record: UserSubagentRecord, preset: EmployeeStarterPreset, installed: boolean, permissionsDone: boolean): boolean {
  if (!record.enabled || !record.updatedAt || record.model || record.fallbackModels?.length || record.maxTokens ||
      record.skills?.length || record.mcpServers?.length || record.knowledgeSources?.length ||
      (record.scope && record.scope.mode !== "global")) return false;
  const previousLevel = previousMedium.has(preset.id) ? "medium" : "high";
  const previousPermission = preset.id === "luming-architect" ? "edit" : preset.id === "chenmo-engineer" ? "auto" : "readonly";
  const permission = record.permissionPreset;
  // A new effort rollout must not reapply the old permission upgrade.
  const upgradePermission = !permissionsDone && permission === previousPermission && permission !== preset.permissionPreset;
  if (!upgradePermission && permission !== preset.permissionPreset) return false;
  const previousEffort = record.thinkingLevel === "xhigh" || (!installed && record.thinkingLevel === previousLevel);
  if (!previousEffort) return false;
  if (!isDeepStrictEqual(record.tools, toolsForEmployeePermissionPreset(permission))) return false;
  return ["zh-CN", "en"].some(locale => {
    const expected = starterEmployeeInput(preset, locale);
    const fields = ["id", "name", "displayName", "role", "category", "avatarTone", "avatarGlyph", "description",
      "memoryEnabled"] as const;
    return fields.every(key => isDeepStrictEqual(record[key], expected[key]));
  });
}

/** Receipt directories are per preset, not per app version: deletion after rollout is intentional. */
export async function seedStarterEmployees(
  host: Pick<HostProcess, "call">,
  dataDir: string,
  locale: string,
  logger: Logger,
): Promise<void> {
  const receipts = join(dataDir, "agent-capabilities", "starter-employees-v1");
  // A separate receipt lets existing installs upgrade unchanged defaults without
  // treating a deliberately deleted employee as a missing first-run install.
  const permissions = join(dataDir, "agent-capabilities", "starter-auto-v1");
  const efforts = join(dataDir, "agent-capabilities", "starter-max-v1");
  await Promise.all([receipts, permissions, efforts].map(dir => mkdir(dir, { recursive: true })));
  const done = new Set(await readdir(receipts));
  const upgraded = new Set(await readdir(permissions));
  const maxed = new Set(await readdir(efforts));
  const pending = EMPLOYEE_STARTER_PRESETS.filter(({ id }) => !done.has(id) || !upgraded.has(id) || !maxed.has(id));
  if (!pending.length) return;

  // Bound the entire local migration, not each employee, on a stalled Host.
  const deadline = Date.now() + 3000;
  const { subagents } = await host.call<{ subagents: UserSubagentRecord[] }>("agents.list", {}, 3000);
  const existing = new Map(subagents.map(record => [record.id, record]));
  const remaining = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new Error("Starter employee setup timed out");
    return ms;
  };
  for (const preset of pending) {
    const record = existing.get(preset.id);
    const installed = done.has(preset.id);
    const permissionsDone = upgraded.has(preset.id);
    try {
      if (!record && !installed) {
        const { subagent } = await host.call<{ subagent: UserSubagentRecord }>(
          "agents.create", { subagent: starterEmployeeInput(preset, locale) }, remaining(),
        );
        if (subagent.id !== preset.id) throw new Error("Unexpected employee ID");
      } else if (record && matchesPreviousStarter(record, preset, installed, permissionsDone)) {
        const { subagent, body } = await host.call<{ subagent: UserSubagentRecord | null; body: string }>(
          "agents.read", { id: preset.id }, remaining(),
        );
        if (!subagent) continue;
        const original = body.trim();
        const legacy = original !== preset.body && effectiveStarterBody(preset.id, original) === preset.body;
        const portrait = legacy ? undefined : starterEmployeeInput(preset, locale).avatarImage;
        if (matchesPreviousStarter(subagent, preset, installed, permissionsDone) && subagent.avatarImage === portrait && (legacy || original === preset.body)) {
          await host.call("agents.update", {
            id: preset.id, subagent: {
              ...(subagent.permissionPreset !== preset.permissionPreset ? {
                permissionPreset: preset.permissionPreset, tools: toolsForEmployeePermissionPreset(preset.permissionPreset),
              } : {}),
              thinkingLevel: preset.thinkingLevel, ifUnchangedStarter: subagent.updatedAt,
            },
          }, remaining());
        }
      }
    } catch {
      logger.app("runtime", "warn", `Starter employee pending: ${preset.id}`);
      continue;
    }
    if (!installed) await mkdir(join(receipts, preset.id), { recursive: true });
    await mkdir(join(permissions, preset.id), { recursive: true });
    await mkdir(join(efforts, preset.id), { recursive: true });
  }
}
