import { modelConfigWithBinding, optionalProviderHeaders, visionFromModelConfig } from "@pi-desktop/agent-runtime";
import { ErrorCodes, isStarAiChatModel, isStarAiProviderId, modelSupportsConversation, OAUTH_AUTH_KIND } from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";
import type { Logger } from "../logger";
import { loadLaunchDirectory, type LaunchDirectorySync } from "./launch-directory.ts";
import type { ModelsDevCatalog } from "../models-dev-catalog";
import type { VendorOAuth } from "../oauth";
import type { RuntimeProvider, SessionCapabilityDefaults } from "./provider-catalog";

export type OneShotBindings = {
  host: Pick<HostProcess, "call">;
  catalog: Pick<ModelsDevCatalog, "modelConfigFor">;
  vendorOAuth: Pick<VendorOAuth, "bindingFor" | "resolveAuth">;
};

/** Bind one main-owned route without loading a session, instructions, skills or tool servers. */
export async function bindOneShotProvider(input: OneShotBindings, provider: RuntimeProvider | undefined, modelId: string) {
  if (!provider || provider.enabled === false || provider.extensionAgentKey) return null;
  const { host, vendorOAuth } = input;
  const binding = provider.models?.find((row) => row.id.trim().toLowerCase() === modelId.trim().toLowerCase());
  const oauth = provider.authKind === OAUTH_AUTH_KIND;
  const account = oauth ? await vendorOAuth.bindingFor(provider.id, modelId) : undefined;
  if (oauth && !account) return null;
  if (!oauth && !binding && provider.models?.length) return null;
  const baseUrl = account?.baseUrl ?? provider.baseUrl;
  const apiStyle = account?.apiStyle ?? provider.apiStyle;
  const modelConfig = account
    ? modelConfigWithBinding(account.modelConfig, binding)
    : input.catalog.modelConfigFor({ providerId: provider.id, vendorKey: provider.vendorKey, baseUrl, apiStyle, modelId });
  let apiKey = "";
  if (!oauth && provider.authKind !== "none") {
    const { value } = await host.call<{ value?: string }>("providers.getSecret", { id: provider.id });
    if (!value) return null;
    apiKey = value;
  }
  return {
    id: provider.id, name: provider.name, vendorKey: provider.vendorKey,
    baseUrl, apiStyle, modelId, modelConfig, apiKey, authKind: provider.authKind,
    supportsVision: visionFromModelConfig(modelConfig),
    supportsReasoning: false, supportedThinkingLevels: ["off" as const],
    ...optionalProviderHeaders(provider.headers),
    ...(oauth ? { resolveAuth: () => vendorOAuth.resolveAuth(provider.id) } : {}),
  };
}

/** Before a group exists, only the configured chat account may receive the goal. */
export async function resolveGoalProvider(input: OneShotBindings & { providers: RuntimeProvider[]; defaults: SessionCapabilityDefaults }) {
  const provider = input.providers.find(p => p.id === input.defaults.defaultProviderId);
  // A managed directory also contains media models. Only its live, bound chat
  // grants are candidates. Never replace an explicit selection or change accounts.
  const managed = isStarAiProviderId(provider?.id);
  const grants = provider?.starAiGroup?.chatModels ?? [];
  const eligible = (id: string) => grants.includes(id) && isStarAiChatModel(id) &&
    provider?.models?.some(binding => binding.id === id);
  const implicit = managed
    ? (provider?.defaultModelId && eligible(provider.defaultModelId) ? provider.defaultModelId : grants.find(eligible))
    : (provider?.defaultModelId && modelSupportsConversation(provider.defaultModelId) ? provider.defaultModelId
      : provider?.models?.find(row => modelSupportsConversation(row.id))?.id);
  const model = input.defaults.defaultModelId || implicit;
  if (provider && model && (!managed || eligible(model))) {
    const bound = await bindOneShotProvider(input, provider, model);
    if (bound && modelSupportsConversation(model, bound.modelConfig)) return bound;
  }
  throw Object.assign(new Error("Select an available default chat model"), { errorCode: ErrorCodes.MODEL_NOT_CONFIGURED });
}

/** Join sign-in publication before a goal, but pin any existing account and model. */
export async function loadGoalProvider(input: OneShotBindings & LaunchDirectorySync & {
  host: HostProcess;
  logger: Logger;
  catalog: Pick<ModelsDevCatalog, "ensureLoaded" | "configureAccount" | "modelConfigFor">;
}) {
  const { host, catalog, logger } = input;
  const settings = await host.call<SessionCapabilityDefaults>("settings.get");
  const { providers, modelDefaults } = await loadLaunchDirectory(
    host, logger, undefined, settings.defaultProviderId, settings, input,
  );
  await catalog.ensureLoaded();
  const selected = providers.providers.find(p => p.id === modelDefaults.defaultProviderId);
  if (selected) catalog.configureAccount(selected);
  return resolveGoalProvider({ ...input, providers: providers.providers, defaults: modelDefaults });
}
