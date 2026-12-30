import { defaultThinkingLevelForProvider, modelSupportsConversation, resolveSessionThinkingLevel, validCanvasTurn,
  type CanvasTurn, type CanvasVideoProfile } from "@pi-desktop/shared";
import { bindingWithCatalogThinkingLevels } from "../models-dev-catalog";
import type { RuntimeProviderConfig } from "@pi-desktop/agent-runtime";
import { checkStudioProvider, studioModels } from "../runtime/studio-turn";
import { bindOneShotProvider, type OneShotBindings } from "../runtime/one-shot-provider";
import type { RuntimeProvider } from "../runtime/provider-catalog";
import { starAiError } from "../star-ai-session";
import { canvasProject, type CanvasHost } from "./canvas-project";

export type CanvasRuntime = Omit<OneShotBindings, "host"> & {
  dataDir: string;
  listProviders: () => Promise<RuntimeProvider[]>;
};

export function canvasAgentHandlers(getHost: CanvasHost, runtime: CanvasRuntime, profiles: () => CanvasVideoProfile[]) {
  const running = new Map<string, { requestId: string; controller: AbortController }>();
  return {
    async stop(input: unknown) {
      const { sessionId, requestId } = (input ?? {}) as Partial<CanvasTurn>;
      const active = sessionId && running.get(sessionId);
      if (active && active.requestId === requestId) active.controller.abort();
    },
    async send(input: unknown) {
      if (!validCanvasTurn(input)) throw starAiError("INVALID_ARGUMENT", "Invalid canvas context.");
      const { sessionId, requestId } = input;
      const models = studioModels(input.models, sessionId);
      if (!models || running.has(sessionId)) throw starAiError("CANVAS_BUSY", "Canvas unavailable or busy.");
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]);
      running.set(sessionId, { requestId, controller });
      try {
        const { host, check } = await canvasProject(getHost, input);
        const provider = (await runtime.listProviders()).find(item => item.id === models.providerId);
        const unavailable = () => starAiError("MODEL_NOT_CONFIGURED", "Canvas chat model unavailable.");
        if (!provider) throw unavailable();
        checkStudioProvider(provider, models.modelId);
        const bound: RuntimeProviderConfig | null = await bindOneShotProvider({ ...runtime, host }, provider, models.modelId);
        if (!bound || !modelSupportsConversation(models.modelId, bound.modelConfig)) throw unavailable();
        const { canvasAgent, modelConfigWithBinding, capabilitiesFromModelConfig } = await import("@pi-desktop/agent-runtime");
        const binding = provider.models?.find(row => row.id === models.modelId);
        const config = bound.modelConfig;
        if (!config) throw unavailable();
        if (config.toolCall === false) throw starAiError("CANVAS_TOOLS_UNSUPPORTED", "Choose a model with tool support.");
        const modelConfig = modelConfigWithBinding(config, binding && bindingWithCatalogThinkingLevels(provider.id, binding, config));
        const capabilities = capabilitiesFromModelConfig(modelConfig);
        const thinkingLevel = resolveSessionThinkingLevel(models.thinkingLevel ?? binding?.defaultThinkingLevel,
          capabilities.supportedThinkingLevels, defaultThinkingLevelForProvider(provider));
        const video = profiles().find(row => row.model === models.video) ?? null;
        const answer = await canvasAgent({ ...bound, modelConfig, ...capabilities, supportedThinkingLevels: [...capabilities.supportedThinkingLevels] },
          { ...input, models: { ...models, thinkingLevel } },
          { signal, sessionId, video, checkOwner: check });
        await check();
        signal.throwIfAborted();
        return answer;
      } catch (error) {
        if (controller.signal.aborted) throw starAiError("TURN_ABORTED", "Canvas stopped.");
        if (signal.aborted) throw starAiError("TIMEOUT", "Canvas planning timed out.");
        throw error;
      } finally { running.delete(sessionId); }
    },
  };
}
