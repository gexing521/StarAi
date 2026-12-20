import { isStarAiProviderId, type GroupChatConfig, type SessionDetail, type UiMessage } from "@pi-desktop/shared";
import { routerContext } from "./group-context.ts";
import type { GroupDecisionPin, GroupOrchestratorDeps } from "./group-deps.ts";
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

const PRIMARY_DECISION_TIMEOUT_MS = 10_000;
const FALLBACK_DECISION_TIMEOUT_MS = 12_000;

/**
 * Tool-free provider boundary with ordered fallback candidates so a renamed or
 * temporarily overloaded Flash group cannot silently stall handoff supervision.
 * Handoff still never falls through to an arbitrary custom provider.
 */
export function requestGroupDecision(
  deps: GroupOrchestratorDeps, session: SessionDetail, config: GroupChatConfig, signal: AbortSignal,
  spend: (usage: UiMessage["usage"]) => void,
  leaderPin?: GroupDecisionPin, overBudget?: () => boolean,
): RequestDecision {
  return async input => {
    if (signal.aborted) return null;
    const isManaged = !session.providerId || isStarAiProviderId(session.providerId);
    let candidates: Array<GroupDecisionPin | undefined>;
    if (isManaged && deps.resolveDecisionCandidates) {
      candidates = await deps.resolveDecisionCandidates(session.providerId, leaderPin).catch(() => []);
    } else if (isManaged && deps.resolveDecisionPin) {
      const pin = await deps.resolveDecisionPin(session.providerId).catch(() => undefined);
      candidates = pin ? [pin] : [];
    } else {
      candidates = [undefined];
    }
    if (signal.aborted) return null;
    if (config.mode === "handoff" && !candidates.some(Boolean)) return null;
    if (!candidates.length) candidates = [undefined];

    let lastError: unknown;
    for (let i = 0; i < candidates.length; i += 1) {
      if (signal.aborted || overBudget?.()) return null;
      const pin = candidates[i];
      try {
        const launch = await deps.resolveEmployeeLaunch({
          sessionId: session.id, session, overridePin: pin, overrideThinking: "off",
        });
        if (signal.aborted) return null;
        if (pin && (launch.providerId !== pin.providerId || launch.modelId !== pin.modelId)) {
          continue;
        }
        const context = routerContext(launch.provider, config, input.system, input.transcript, input.query);
        if (!context) return null;
        const jsonObject = config.mode === "handoff" && pin?.modelId === "deepseek-v4.1-flash" &&
          isStarAiProviderId(pin.providerId) && launch.provider.id === pin.providerId && launch.provider.modelId === pin.modelId;
        const timeoutMs = i === 0 ? PRIMARY_DECISION_TIMEOUT_MS : FALLBACK_DECISION_TIMEOUT_MS;
        const deadline = pin ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : signal;
        try {
          const result = await meteredGroupCompletion(spend, onUsage => deps.completeTurn(launch.provider, context, "off", {
            signal: deadline,
            maxOutputTokens: input.maxOutputTokens,
            ...(jsonObject ? { jsonObject: true } : {}),
            maxTransientRetries: 1,
            maxRateLimitRetries: 1,
            sessionId: groupAffinitySessionId(session.id, "__router__"),
            onUsage,
            onTransportRebuild: deps.onTransportRebuild,
          }));
          deadline.throwIfAborted();
          return result.text;
        } catch (error) {
          if (signal.aborted) throw signal.reason;
          if (deadline.aborted) {
            lastError = deadline.reason;
            continue;
          }
          lastError = error;
          continue;
        }
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        lastError = error;
      }
    }
    if (lastError !== undefined) throw lastError;
    return null;
  };
}

export function discussionRouter(request: RequestDecision): LightweightRouterFn {
  return async input => {
    const text = await request({ system: buildSupervisorPrompt(input), transcript: input.recentTranscript,
      query: input.userText, maxOutputTokens: 220 });
    return text ? parseRouterJsonResponse(text) : null;
  };
}
