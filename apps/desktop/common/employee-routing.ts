import {
  STARAI_DEFAULT_GPT_GROUP_PREFIX,
  effectiveStarterBody,
  starterForProfile,
  type EmployeeProfile,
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

function grantsChat(provider: EmployeeProvider, modelId: string) {
  return isStarAiProviderId(provider.id) && provider.enabled !== false &&
    provider.starAiGroup?.chatModels?.includes(modelId) && provider.models?.some(m => m.id === modelId);
}

/** The supervisor route is separate from employee defaults and their account bindings. */
export function groupDecisionRoute(providers: readonly EmployeeProvider[], currentProviderId?: string): SubagentModelPin | undefined {
  if (currentProviderId && !isStarAiProviderId(currentProviderId)) return;
  const modelId = "deepseek-v4.1-flash";
  const eligible = providers.filter(p => grantsChat(p, modelId) &&
    /^deepseek(?:【高并发】|\[高并发\]|高并发)(?:\[推荐\])?$/iu.test(p.starAiGroup?.id.replace(/\s/g, "") ?? ""));
  const providerId = eligible.map(p => p.id).sort()[0];
  return providerId ? { providerId, modelId } : undefined;
}

/** Ordered internal supervisor candidates; not part of employee preference routing. */
export function groupDecisionRoutes(
  providers: readonly EmployeeProvider[], currentProviderId?: string, leaderPin?: SubagentModelPin,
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
  const otherDeepSeek = providers.filter(p => grantsChat(p, flashId)).sort((a, b) => a.id.localeCompare(b.id));
  for (const p of otherDeepSeek) {
    if (out.length >= 2) break;
    add({ providerId: p.id, modelId: flashId });
  }
  const anyFlash = providers
    .filter(p => isStarAiProviderId(p.id) && p.enabled !== false && p.starAiGroup?.chatModels?.length)
    .flatMap(p => (p.starAiGroup?.chatModels ?? []).filter(m => /flash/i.test(m) && grantsChat(p, m))
      .map(modelId => ({ providerId: p.id, modelId })))
    .sort((a, b) => `${a.providerId}\0${a.modelId}`.localeCompare(`${b.providerId}\0${b.modelId}`));
  if (out.length < 2 && anyFlash[0]) add(anyFlash[0]);
  if (leaderPin && providers.some(p => p.id === leaderPin.providerId && grantsChat(p, leaderPin.modelId))) add(leaderPin);
  for (const p of otherDeepSeek) {
    if (out.length >= 3) break;
    add({ providerId: p.id, modelId: flashId });
  }
  return out.slice(0, 3);
}

/** Use only the live GPT top binding in this managed account; never infer or switch accounts. */
export function employeeRoute(id: string | undefined, providers: readonly EmployeeProvider[]): SubagentModelPin | undefined {
  if (!id || !findEmployeeStarterPreset(id)) return;
  const modelId = "gpt-6.3-astra";
  let chosen: EmployeeProvider | undefined;
  let best = -1;
  for (const provider of providers) {
    const group = provider.starAiGroup;
    if (!group || !grantsChat(provider, modelId)) continue;
    const name = group.id.trim().toLowerCase();
    const prefix = STARAI_DEFAULT_GPT_GROUP_PREFIX;
    if (!name.startsWith(prefix)) continue;
    const suffix = name.slice(prefix.length);
    if (suffix && suffix !== "[推荐]" && !/^-[^\s-].*$/u.test(suffix)) continue;
    const score = !suffix ? 3 : suffix === "[推荐]" ? 2 : 1;
    if (score < best || (score === best && chosen && chosen.id <= provider.id)) continue;
    chosen = provider;
    best = score;
  }
  return chosen && { providerId: chosen.id, modelId };
}

/** Explicit and fallback model choices belong to the employee. */
export function automaticEmployeeRole(profile?: EmployeeProfile): string | undefined {
  return profile && !profile.model && !profile.fallbackModels?.length ? starterForProfile(profile)?.id : undefined;
}

export function employeeDelegate(role: SubagentDefinition, providers: readonly EmployeeProvider[]): SubagentDefinition {
  if (role.modeOwner || role.source !== "user" || !starterForProfile(role)) return role;
  const prompt = role.prompt && effectiveStarterBody(role.name, role.prompt);
  const hasPin = Boolean(role.model || role.fallbackModels?.length);
  const model = !hasPin ? employeeRoute(role.name, providers) : undefined;
  if (!model && prompt === role.prompt) return role;
  return { ...role, prompt, ...(model ? { model } : {}) };
}
