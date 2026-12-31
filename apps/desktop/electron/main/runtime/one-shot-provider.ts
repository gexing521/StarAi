import { modelConfigWithBinding, optionalProviderHeaders, visionFromModelConfig } from "@pi-desktop/agent-runtime";
import { OAUTH_AUTH_KIND } from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";
import type { ModelsDevCatalog } from "../models-dev-catalog";
import type { VendorOAuth } from "../oauth";
import type { RuntimeProvider } from "./provider-catalog";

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
