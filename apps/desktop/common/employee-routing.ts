import {
  findEmployeeStarterPreset,
  isStarAiProviderId,
  type StarAiGroupInfo,
  type SubagentDefinition,
  type SubagentModelPin,
} from "@pi-desktop/shared";

type EmployeeProvider = {
  id: string;
  enabled?: boolean;
  starAiGroup?: StarAiGroupInfo;
  models?: readonly { id: string }[];
};

// Match only the intended billing routes, never descriptions or the account-wide default.
function priority(model: string, group: StarAiGroupInfo): number | undefined {
  const name = group.id.replace(/\s/g, "").toLowerCase();
  if (model.startsWith("gpt-")) return /^gpt顶级(?:渠道|分组)(?:\[推荐\])?$/.test(name) ? 1 : undefined;
  if (model.startsWith("claude-")) return /^claude\[quick渠道超高智商\](?:\[推荐\])?$/.test(name) ? 1 : undefined;
  if (model.startsWith("gemini-")) return /^gemini稳定分组(?:-高缓)?$/.test(name) ? 1 : undefined;
  if (!/^(?:deepseek|kimi|glm|minimax|qwen|doubao|baichuan|ernie|hunyuan)-/.test(model)) return;
  if (name === "auto" || typeof group.ratio !== "number" || !Number.isFinite(group.ratio) || group.ratio < 0) return;
  return group.ratio;
}

/** Resolve only verified chat grants in this account's live directory. Never persist a route. */
export function employeeRoute(id: string | undefined, providers: readonly EmployeeProvider[]): SubagentModelPin | undefined {
  const modelId = id && findEmployeeStarterPreset(id)?.recommendedModelHint;
  if (!modelId) return;
  let chosen: EmployeeProvider | undefined;
  let best = -1;
  for (const provider of providers) {
    const group = provider.starAiGroup;
    if (!isStarAiProviderId(provider.id) || provider.enabled === false || !group?.chatModels?.includes(modelId)) continue;
    if (!provider.models?.some(m => m.id === modelId)) continue;
    const score = priority(modelId, group);
    if (score === undefined || score < best || (score === best && chosen && chosen.id <= provider.id)) continue;
    chosen = provider;
    best = score;
  }
  return chosen && { providerId: chosen.id, modelId };
}

export function employeeDelegate(role: SubagentDefinition, providers: readonly EmployeeProvider[]): SubagentDefinition {
  if (role.modeOwner || role.source !== "user" || role.model || !findEmployeeStarterPreset(role.name)) return role;
  const model = employeeRoute(role.name, providers);
  return model ? { ...role, model } : role;
}
