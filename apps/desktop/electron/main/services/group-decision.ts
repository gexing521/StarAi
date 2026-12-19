import { isStarAiProviderId, type GroupChatConfig, type SessionDetail, type UiMessage } from "@pi-desktop/shared";
import { routerContext } from "./group-context.ts";
import type { GroupOrchestratorDeps } from "./group-deps.ts";
import { buildSupervisorPrompt } from "./group-discussion.ts";
import { groupAffinitySessionId } from "./group-employee-turn.ts";
import { parseRouterJsonResponse, type LightweightRouterFn } from "./group-router.ts";
import { meteredGroupCompletion } from "./group-usage.ts";

export type DecisionRequest = {
  system: string;
  transcript: string;
  query: string;
  maxOutputTokens: number;
};
export type RequestDecision = (input: DecisionRequest) => Promise<string | null>;

/** One tool-free provider boundary. Handoff never falls through to a worker or a custom provider. */
export function requestGroupDecision(
  deps: GroupOrchestratorDeps, session: SessionDetail, config: GroupChatConfig, signal: AbortSignal,
  spend: (usage: UiMessage["usage"]) => void,
): RequestDecision {
  return async input => {
    if (signal.aborted) return null;
    const pin = !session.providerId || isStarAiProviderId(session.providerId)
      ? await deps.resolveDecisionPin?.(session.providerId).catch(() => undefined) : undefined;
    if (signal.aborted || (config.mode === "handoff" && !pin)) return null;
    const launch = await deps.resolveEmployeeLaunch({ sessionId: session.id, session, overridePin: pin, overrideThinking: "off" });
    if (signal.aborted || (pin && (launch.providerId !== pin.providerId || launch.modelId !== pin.modelId))) return null;
    const context = routerContext(launch.provider, config, input.system, input.transcript, input.query);
    if (!context) return null;
    const deadline = pin ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : signal;
    try {
      const result = await meteredGroupCompletion(spend, onUsage => deps.completeTurn(launch.provider, context, "off", {
        signal: deadline, maxOutputTokens: input.maxOutputTokens, sessionId: groupAffinitySessionId(session.id, "__router__"), onUsage,
      }));
      deadline.throwIfAborted();
      return result.text;
    } catch (error) {
      if (deadline.aborted) throw deadline.reason;
      throw error;
    }
  };
}

export function discussionRouter(request: RequestDecision): LightweightRouterFn {
  return async input => {
    const text = await request({ system: buildSupervisorPrompt(input), transcript: input.recentTranscript,
      query: input.userText, maxOutputTokens: 220 });
    return text ? parseRouterJsonResponse(text) : null;
  };
}
