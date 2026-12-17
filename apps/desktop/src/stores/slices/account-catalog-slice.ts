import { isStarAiProviderId } from "@pi-desktop/shared";
import type { AppState } from "../app-state";
import { createCatalogSlice, type CatalogSliceDependencies } from "./catalog-slice";

/** Keep display-only previews separate from the provider catalog, including during unrelated refreshes. */
export function createAccountCatalogSlice(deps: CatalogSliceDependencies) {
  const { get, set, catalogRuntime } = deps;
  let authorized: boolean | undefined;
  const external = (providers: AppState["providers"]) => providers.filter(row => !isStarAiProviderId(row.id));
  const catalog = createCatalogSlice({
    ...deps,
    set: update => set(state => {
      const change = typeof update === "function" ? update(state) : update;
      if (!change.providers || authorized === undefined) return change;
      if (!authorized) return { ...change, providers: external(change.providers) };
      return { ...change, starAiDirectory: { phase: "ready" } };
    }),
  });
  const receiveStarAiDirectory: AppState["receiveStarAiDirectory"] = status => {
    authorized = status.phase === "ready";
    if (authorized) {
      // Keep the previous status until the first provider write. History can finish later.
      const pending = catalog.refreshProviders();
      const generation = catalogRuntime.providerGeneration();
      void pending.catch(() => {
        if (generation !== catalogRuntime.providerGeneration()) return;
        if (get().starAiDirectory?.phase !== "ready") set({ starAiDirectory: { phase: "failed" } });
        console.warn("StarAI provider refresh failed");
      });
      return;
    }
    catalogRuntime.beginProviderRefresh();
    set(state => ({
      starAiDirectory: status,
      providers: external(state.providers),
      providerModels: Object.fromEntries(Object.entries(state.providerModels).filter(([id]) => !isStarAiProviderId(id))),
    }));
  };
  return { ...catalog, receiveStarAiDirectory };
}
