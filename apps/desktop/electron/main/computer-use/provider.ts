import { bindOneShotProvider, type OneShotBindings } from "../runtime/one-shot-provider.ts";
import type { SessionCoordination } from "../runtime/session-coordination";

/** Resolve the same provider/model pair as the conversation, not a separate
 * computer-use preference. A disabled or missing account never redirects to
 * an unrelated endpoint. Secrets stay in Electron main. */
export async function resolveComputerUseProvider(input: OneShotBindings & {
  sessionId: string;
  activeTurnModel: SessionCoordination["activeTurnModel"];
  listProviders: () => Promise<import("../runtime/provider-catalog").RuntimeProvider[]>;
}) {
  const { sessionId, activeTurnModel } = input;
  // The launch already resolved session pins, employee routing and defaults.
  // Do not repeat selection against mutable settings or accept a tool-supplied id.
  const turn = activeTurnModel(sessionId);
  if (!turn) return null;
  const { providerId, modelId } = turn;
  const providers = await input.listProviders();
  const provider = providers.find((row) => row.id === providerId);
  if (activeTurnModel(sessionId) !== turn) return null;
  const bound = await bindOneShotProvider(input, provider, modelId);
  return activeTurnModel(sessionId) === turn ? bound : null;
}
