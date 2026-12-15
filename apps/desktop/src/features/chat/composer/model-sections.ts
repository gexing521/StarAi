import {
  findStarAiDefaultGptGroup,
  isStarAiProviderId,
  resolveStarAiGroupService,
  sortStarAiGroupsByRatio,
  STARAI_CHAT_SERVICES,
  type ModelInfo,
  type ProviderPublic,
  type StarAiService,
} from "@pi-desktop/shared";

export type ComposerModelGroup = {
  provider: ProviderPublic;
  providerDisplayName: string;
  providerSearchText: string;
  models: ModelInfo[];
};

type Source = { id: string; label: string; count: number; groups: ComposerModelGroup[] } & (
  | { kind: "service"; service: StarAiService }
  | { kind: "auto" | "provider" }
);
export type ComposerModelSection = Source | { id: string; kind: "recent"; count: number };

/** The site's service selector classifies billing groups, including mixed-model groups, by their real group ID. */
export function composerModelSections(groups: ComposerModelGroup[]): Source[] {
  const services = new Map<StarAiService, ComposerModelGroup[]>();
  const otherSources: Source[] = [];
  for (const group of groups) {
    if (!group.models.length) continue;
    const { provider } = group;
    if (!isStarAiProviderId(provider.id)) {
      otherSources.push({ id: `provider:${provider.id}`, kind: "provider", label: group.providerDisplayName,
        count: group.models.length, groups: [group] });
      continue;
    }
    const channel = provider.starAiGroup;
    if (!channel?.chatModels?.length) continue;
    if (channel.id === "auto") {
      otherSources.push({ id: "auto", kind: "auto", label: "auto", count: group.models.length, groups: [group] });
      continue;
    }
    const service = resolveStarAiGroupService(channel);
    if (service === "media") continue;
    const options = services.get(service) ?? [];
    options.push(group);
    services.set(service, options);
  }
  const serviceSources: Source[] = STARAI_CHAT_SERVICES.flatMap((service) => {
    const options = services.get(service);
    if (!options?.length) return [];
    const sortedGroups = sortStarAiGroupsByRatio(options.map(group => ({ group, ratio: group.provider.starAiGroup?.ratio })));
    return [{ id: `service:${service}`, kind: "service" as const, service, label: service,
      count: options.length, groups: sortedGroups.map(({ group }) => group) }];
  });
  return [...serviceSources, ...otherSources];
}

/**
 * Resolve which billing group is shown under an active service section.
 * Respects an explicit dropdown choice or the session's current provider when
 * it belongs to that service; when switching into the GPT service from another
 * service, defaults to the "gpt顶级渠道*" channel.
 */
export function resolveSelectedServiceGroup(
  activeSource: Source | undefined,
  groupChoice: string | null,
  currentProviderId: string | undefined,
): ComposerModelGroup | undefined {
  if (activeSource?.kind !== "service") return undefined;
  const serviceGroups = activeSource.groups;
  const matched = serviceGroups.find((group) => group.provider.id === (groupChoice ?? currentProviderId));
  if (matched || groupChoice !== null) return matched;
  if (activeSource.service !== "gpt") return undefined;
  return findStarAiDefaultGptGroup(
    serviceGroups.map((group) => ({
      id: group.provider.starAiGroup?.id ?? group.providerDisplayName,
      group,
    })),
  )?.group;
}
