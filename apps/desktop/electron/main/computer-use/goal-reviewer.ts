import type { completeOneShot, RuntimeProviderConfig } from "@pi-desktop/agent-runtime";
import type { GoalReviewer } from "@pi-desktop/computer-use";
import {
  COMPUTER_USE_DEFAULTS,
  type AppSettings,
  type ComputerGrantView,
} from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";

const UNKNOWN = '{"verdict":"unknown"}';
const REVIEW_TIMEOUT_MS = 20_000;

/** Same session model as the planner, with a separate, tool-free context. */
export function createGoalReviewer(options: {
  provider: RuntimeProviderConfig;
  sessionId: string;
  host: Pick<HostProcess, "call">;
  complete: typeof completeOneShot;
  signal: AbortSignal;
  takeoverGeneration: () => number;
  log?: (message: string, data?: Record<string, unknown>) => void;
}): GoalReviewer {
  const { provider, sessionId, host, signal } = options;
  return async (request) => {
    signal.throwIfAborted();
    const generation = options.takeoverGeneration();
    try {
      // Sharing or the window grant can change while capturing or awaiting review.
      const authorized = async () => {
        const [settings, { grant }] = await Promise.all([
          host.call<AppSettings>("settings.get"),
          host.call<{ grant: ComputerGrantView | null }>("computer.grantDescribe", {}),
        ]);
        signal.throwIfAborted();
        const config = settings.computerUse;
        return config?.enabled === true && (config.defaultCapture ?? COMPUTER_USE_DEFAULTS.capture) === "a11y-and-pixels"
          && grant?.state === "active" && grant.sessionId === sessionId && grant.capture === "a11y-and-pixels"
          && grant.grantId === request.grantId && grant.targetId === request.targetId && grant.revision === request.revision;
      };
      if (!await authorized() || options.takeoverGeneration() !== generation) return UNKNOWN;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(REVIEW_TIMEOUT_MS)]);
      const result = await options.complete(provider, {
        systemPrompt: request.system,
        messages: [{ role: "user", timestamp: Date.now(), content: [
          { type: "text", text: JSON.stringify({ goal: request.instruction }) },
          { type: "image", data: request.capture.base64, mimeType: request.capture.mimeType },
        ] }],
      }, "off", {
        sessionId, signal: deadline, jsonObject: true, maxOutputTokens: 64,
        maxTransientRetries: 0, maxRateLimitRetries: 0,
      });
      deadline.throwIfAborted();
      return await authorized() ? result.text : UNKNOWN;
    } catch {
      signal.throwIfAborted();
      // Do not include provider errors, screenshots or model text in logs.
      options.log?.("Computer visual review failed or timed out");
      return UNKNOWN;
    }
  };
}
