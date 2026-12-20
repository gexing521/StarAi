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
  if (model.startsWith("gemini-")) return /^gemini稳定分组(?:-高缓)?$/.test(name) ? 1 : undefined;
  if (!/^(?:deepseek|kimi|glm|minimax|qwen|doubao|baichuan|ernie|hunyuan)-/.test(model)) return;
  if (name === "auto" || typeof group.ratio !== "number" || !Number.isFinite(group.ratio) || group.ratio < 0) return;
  return group.ratio;
}

function grantsChat(provider: EmployeeProvider, modelId: string) {
  return isStarAiProviderId(provider.id) && provider.enabled !== false &&
    provider.starAiGroup?.chatModels?.includes(modelId) && provider.models?.some(m => m.id === modelId);
}

/** The group supervisor is not an employee. Do not select it by price or change a worker's pin. */
export function groupDecisionRoute(providers: readonly EmployeeProvider[], currentProviderId?: string): SubagentModelPin | undefined {
  if (currentProviderId && !isStarAiProviderId(currentProviderId)) return;
  const modelId = "deepseek-v4.1-flash";
  const eligible = providers.filter(p => grantsChat(p, modelId) &&
    /^deepseek(?:【高并发】|\[高并发\]|高并发)(?:\[推荐\])?$/iu.test(p.starAiGroup?.id.replace(/\s/g, "") ?? ""));
  const providerId = eligible.map(p => p.id).sort()[0];
  return providerId ? { providerId, modelId } : undefined;
}

/**
 * Ordered supervisor decision candidates: primary high-concurrency Flash route,
 * then other authorized flash routes (so a renamed group never stalls handoff
 * supervision), and finally an explicit leader pin if live.
 */
export function groupDecisionRoutes(
  providers: readonly EmployeeProvider[],
  currentProviderId?: string,
  leaderPin?: SubagentModelPin,
): SubagentModelPin[] {
  if (currentProviderId && !isStarAiProviderId(currentProviderId)) return [];
  const out: SubagentModelPin[] = [];
  const seen = new Set<string>();
  const add = (pin: SubagentModelPin | undefined) => {
    if (!pin) return;
    const key = `${pin.providerId}\0${pin.modelId}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(pin);
  };
  add(groupDecisionRoute(providers, currentProviderId));
  const flashId = "deepseek-v4.1-flash";
  const otherDeepSeek = providers
    .filter(p => grantsChat(p, flashId))
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const p of otherDeepSeek) {
    if (out.length >= 2) break;
    add({ providerId: p.id, modelId: flashId });
  }
  const anyFlash = providers
    .filter(p => isStarAiProviderId(p.id) && p.enabled !== false && p.starAiGroup?.chatModels?.length)
    .flatMap(p => (p.starAiGroup?.chatModels ?? [])
      .filter(m => /flash/i.test(m) && grantsChat(p, m))
      .map(modelId => ({ providerId: p.id, modelId })))
    .sort((a, b) => `${a.providerId}\0${a.modelId}`.localeCompare(`${b.providerId}\0${b.modelId}`));
  if (out.length < 2 && anyFlash[0]) add(anyFlash[0]);
  if (leaderPin && providers.some(p => p.id === leaderPin.providerId && grantsChat(p, leaderPin.modelId))) {
    add(leaderPin);
  }
  for (const p of otherDeepSeek) {
    if (out.length >= 3) break;
    add({ providerId: p.id, modelId: flashId });
  }
  return out.slice(0, 3);
}

/** Resolve only verified chat grants in this account's live directory. Never persist a route. */
export function employeeRoute(id: string | undefined, providers: readonly EmployeeProvider[]): SubagentModelPin | undefined {
  const preset = id ? findEmployeeStarterPreset(id) : undefined;
  if (!preset?.recommendedModelHint) return;
  const modelId = preset.recommendedModelHint;
  let chosen: EmployeeProvider | undefined;
  let best = -1;
  for (const provider of providers) {
    const group = provider.starAiGroup;
    if (!group || (preset.recommendedGroupHint && group.id !== preset.recommendedGroupHint) || !grantsChat(provider, modelId)) continue;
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
