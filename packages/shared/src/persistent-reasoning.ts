import { isStarAiProviderId } from "./types/providers.js";

/** Only the managed loopback may switch a Chat Completions binding to Responses. */
export function supportsPersistentReasoning(
  provider: { id?: string; apiStyle?: string | null } | null | undefined,
  modelId: string | undefined,
): boolean {
  if (!provider || !/^gpt-6\.3-astra(?:-\d{4}-\d{2}-\d{2})?$/i.test(modelId ?? "")) return false;
  return isStarAiProviderId(provider.id) || provider.apiStyle === "responses" || provider.apiStyle === "openai-responses";
}
