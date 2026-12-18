import { isStarAiProviderId, type GroupChatConfig, type SessionDetail, type UiMessage } from "@pi-desktop/shared";
import { routerContext } from "./group-context.ts";
import { buildSupervisorPrompt } from "./group-discussion.ts";
import { groupAffinitySessionId } from "./group-employee-turn.ts";
import type { GroupOrchestratorDeps } from "./group-orchestrator.ts";
import { parseRouterJsonResponse, type LightweightRouterFn } from "./group-router.ts";
import { meteredGroupCompletion } from "./group-usage.ts";

/** Decisions are tool-free and cancellable. A failed call is never replayed on a different provider. */
export function groupDecisionRouter(
  deps: GroupOrchestratorDeps, session: SessionDetail, config: GroupChatConfig, signal: AbortSignal,
  spend: (usage: UiMessage["usage"]) => void,
): LightweightRouterFn | undefined {
  const handoff = config.mode === "handoff";
  if (!handoff && config.mode !== "discuss") return;
  return async input => {
    if (signal.aborted) return null;
    // A custom session provider is not permission to send the transcript to a managed service.
    const pin = !session.providerId || isStarAiProviderId(session.providerId)
      ? await deps.resolveDecisionPin?.(session.providerId).catch(() => undefined) : undefined;
    if (signal.aborted || (handoff && !pin)) return null;
    const launch = await deps.resolveEmployeeLaunch({ sessionId: session.id, session, overridePin: pin, overrideThinking: "off" });
    if (signal.aborted || (pin && (launch.providerId !== pin.providerId || launch.modelId !== pin.modelId))) return null;
    const context = routerContext(launch.provider, config, buildSupervisorPrompt(input, handoff), input.recentTranscript, input.userText);
    if (!context) return null;
    const deadline = pin ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : signal;
    const result = await meteredGroupCompletion(spend, onUsage => deps.completeTurn(launch.provider, context, "off", {
      signal: deadline, maxOutputTokens: 220, sessionId: groupAffinitySessionId(session.id, "__router__"), onUsage,
    }));
    return deadline.aborted ? null : parseRouterJsonResponse(result.text, handoff);
  };
}
