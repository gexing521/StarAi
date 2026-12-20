import { modelConfigWithBinding, optionalProviderHeaders, visionFromModelConfig } from "@pi-desktop/agent-runtime";
import { OAUTH_AUTH_KIND } from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";
import type { ModelsDevCatalog } from "../models-dev-catalog";
import type { VendorOAuth } from "../oauth";
import type { RuntimeProvider } from "../runtime/provider-catalog";
import type { SessionCoordination } from "../runtime/session-coordination";

/** Resolve the same provider/model pair as the conversation, not a separate
 * computer-use preference. A disabled or missing account never redirects to
 * an unrelated endpoint. Secrets stay in Electron main. */
export async function resolveComputerUseProvider(input: {
  host: Pick<HostProcess, "call">;
  sessionId: string;
  activeTurnModel: SessionCoordination["activeTurnModel"];
  listProviders: () => Promise<RuntimeProvider[]>;
  catalog: Pick<ModelsDevCatalog, "modelConfigFor">;
  vendorOAuth: Pick<VendorOAuth, "bindingFor" | "resolveAuth">;
}) {
  const { host, sessionId, activeTurnModel, vendorOAuth } = input;
  // The launch already resolved session pins, employee routing and defaults.
  // Do not repeat selection against mutable settings or accept a tool-supplied id.
  const turn = activeTurnModel(sessionId);
  if (!turn) return null;
  const { providerId, modelId } = turn;
  const providers = await input.listProviders();
  const provider = providers.find((row) => row.id === providerId);
  if (!provider || provider.enabled === false || provider.extensionAgentKey || activeTurnModel(sessionId) !== turn) return null;
  const binding = provider.models?.find((row) => row.id.trim().toLowerCase() === modelId.trim().toLowerCase());
  const oauth = provider.authKind === OAUTH_AUTH_KIND;
  const account = oauth ? await vendorOAuth.bindingFor(provider.id, modelId) : undefined;
  if (oauth && !account) return null;
  if (!oauth && !binding && provider.models?.length) return null;

  const baseUrl = account?.baseUrl ?? provider.baseUrl;
  const apiStyle = account?.apiStyle ?? provider.apiStyle;
  // listRuntimeProviders loads the local models.dev snapshot and registers the
  // exact account's image-input overrides before this lookup.
  const modelConfig = account
    ? modelConfigWithBinding(account.modelConfig, binding)
    : input.catalog.modelConfigFor({ providerId: provider.id, vendorKey: provider.vendorKey, baseUrl, apiStyle, modelId });
  let apiKey = "";
  if (!oauth && provider.authKind !== "none") {
    const { value } = await host.call<{ value?: string }>("providers.getSecret", { id: provider.id });
    if (!value) return null;
    apiKey = value;
  }
  if (activeTurnModel(sessionId) !== turn) return null;
  return {
    id: provider.id, name: provider.name, vendorKey: provider.vendorKey,
    baseUrl, apiStyle, modelId, modelConfig, apiKey, authKind: provider.authKind,
    supportsVision: visionFromModelConfig(modelConfig),
    supportsReasoning: false, supportedThinkingLevels: ["off" as const],
    ...optionalProviderHeaders(provider.headers),
    ...(oauth ? { resolveAuth: () => vendorOAuth.resolveAuth(provider.id) } : {}),
  };
}
