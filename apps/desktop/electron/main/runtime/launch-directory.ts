import { ErrorCodes, isStarAiProviderId } from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";
import type { Logger } from "../logger";
import type { RuntimeProvider, SessionCapabilityDefaults } from "./provider-catalog";

export type LaunchDirectorySync = {
  getPendingStarAiSync?: () => Promise<unknown> | undefined;
  recoverStarAiDirectory?: () => Promise<unknown> | undefined;
};

/** Resolve a single provider snapshot before creating a turn. Never retry a prompt. */
export async function loadLaunchDirectory(
  host: HostProcess,
  logger: Logger,
  sessionId: string | undefined,
  requestedProviderId: string | undefined,
  settings: SessionCapabilityDefaults,
  sync: LaunchDirectorySync,
) {
  const preferred = requestedProviderId || settings.defaultProviderId;
  const managed = isStarAiProviderId(preferred);
  const mayUseStarAi = !preferred || managed;
  const list = () => host.call<{ providers: RuntimeProvider[] }>("providers.list", { includeDisabled: false });
  // A sign-in can close its window before publishing the account's routes.
  const pending = mayUseStarAi ? sync.getPendingStarAiSync?.() : undefined;
  if (pending) await pending;
  let providers = await list();
  const missing = () => managed
    ? !providers.providers.some(row => row.id === preferred && row.enabled !== false)
    : !preferred && providers.providers.length === 0;

  if (!pending && missing()) {
    const recovery = sync.recoverStarAiDirectory?.();
    if (recovery) {
      const data = { pinned: Boolean(requestedProviderId), providerCount: providers.providers.length };
      try {
        await recovery;
        providers = await list();
      } catch (error) {
        logger.app("provider", "warn", "StarAI launch directory refresh failed", { sessionId, data });
        throw error;
      }
      const stillMissing = missing();
      logger.app("provider", stillMissing ? "warn" : "info", "StarAI launch directory refreshed", {
        sessionId, data: { ...data, refreshedCount: providers.providers.length, stillMissing },
      });
    }
  }

  // Publication may have finished after the caller read settings. Only unpinned
  // sessions inherit the newly published default; explicit bindings stay exact.
  const modelDefaults = !requestedProviderId && mayUseStarAi &&
    providers.providers.some(row => isStarAiProviderId(row.id))
    ? await host.call<SessionCapabilityDefaults>("settings.get")
    : settings;
  // Do not fall through to the first unrelated endpoint after suspension.
  if (managed && !requestedProviderId && !providers.providers.some(row =>
    row.id === modelDefaults.defaultProviderId && isStarAiProviderId(row.id) && row.enabled !== false,
  )) {
    throw Object.assign(new Error("StarAI default group unavailable; select a chat group again."), {
      errorCode: ErrorCodes.MODEL_NOT_CONFIGURED,
    });
  }
  return { providers, modelDefaults };
}
