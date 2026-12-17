import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  effectiveStarterBody, EMPLOYEE_STARTER_PRESETS, type EmployeeStarterPreset, type UserSubagentRecord,
} from "@pi-desktop/shared";
import { starterEmployeeInput } from "../../../common/starter-employee-input";
import type { HostProcess } from "../host-process";
import type { Logger } from "../logger";

const previousMedium = new Set(["chenmo-engineer", "linche-designer", "wenxi-copywriter"]);

function matchesPreviousStarter(record: UserSubagentRecord, preset: EmployeeStarterPreset): boolean {
  if (!record.enabled || !record.updatedAt || record.model || record.fallbackModels?.length || record.maxTokens ||
      record.skills?.length || record.mcpServers?.length || record.knowledgeSources?.length ||
      (record.scope && record.scope.mode !== "global")) return false;
  const previousLevel = previousMedium.has(preset.id) ? "medium" : "high";
  if (record.thinkingLevel !== previousLevel) return false;
  return ["zh-CN", "en"].some(locale => {
    const expected = starterEmployeeInput(preset, locale);
    const fields = ["id", "name", "displayName", "role", "category", "avatarTone", "avatarGlyph", "description",
      "permissionPreset", "tools", "memoryEnabled"] as const;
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
  await mkdir(receipts, { recursive: true });
  const done = new Set(await readdir(receipts));
  const pending = EMPLOYEE_STARTER_PRESETS.filter(({ id }) => !done.has(id));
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
    try {
      if (!record) {
        const { subagent } = await host.call<{ subagent: UserSubagentRecord }>(
          "agents.create", { subagent: starterEmployeeInput(preset, locale) }, remaining(),
        );
        if (subagent.id !== preset.id) throw new Error("Unexpected employee ID");
      } else if (matchesPreviousStarter(record, preset)) {
        const { subagent, body } = await host.call<{ subagent: UserSubagentRecord | null; body: string }>(
          "agents.read", { id: preset.id }, remaining(),
        );
        if (!subagent) continue;
        const original = body.trim();
        const legacy = original !== preset.body && effectiveStarterBody(preset.id, original) === preset.body;
        const portrait = legacy ? undefined : starterEmployeeInput(preset, locale).avatarImage;
        if (matchesPreviousStarter(subagent, preset) && subagent.avatarImage === portrait && (legacy || original === preset.body)) {
          await host.call("agents.update", {
            id: preset.id, subagent: { thinkingLevel: preset.thinkingLevel, ifUnchangedStarter: subagent.updatedAt },
          }, remaining());
        }
      }
    } catch {
      logger.app("runtime", "warn", `Starter employee pending: ${preset.id}`);
      continue;
    }
    await mkdir(join(receipts, preset.id), { recursive: true });
  }
}
