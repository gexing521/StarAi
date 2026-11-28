import { completeOneShot, type RuntimeProviderConfig } from "@pi-desktop/agent-runtime";
import { runComputerLoop, type DecisionRequest, type Observation } from "@pi-desktop/computer-use";
import {
  COMPUTER_USE_DEFAULTS,
  validateComputerToolArgs,
  type AppSettings,
  type ComputerActResult,
  type ComputerCapabilities,
  type ComputerConsentDecision,
  type ComputerConsentReason,
  type ComputerCursorEvent,
  type ComputerGrantView,
  type ComputerInspection,
  type ComputerRunResult,
  type ComputerStepRecord,
  type ComputerTarget,
} from "@pi-desktop/shared";
import type { Context } from "@earendil-works/pi-ai";
import type { LocalToolHandler, LocalToolResult } from "../agent-sidecar";
import type { HostProcess } from "../host-process";
import { captureGrantedWindow } from "./capture";
import type { ComputerCursorOverlay } from "./cursor-overlay";

/**
 * The `Computer` tool handler (ADR 0342 §1, §2).
 *
 * The loop lives here because it needs two things host-core deliberately does
 * not have: a model provider and Chromium. Everything that can *refuse* stays
 * in host-core, and this handler cannot talk itself past any of it — it asks
 * for a grant it cannot shape, holds none of its own, and re-reads the live
 * grant from the host on every observation.
 *
 * Since ADR 0344 the grant is desktop-wide and minted here, automatically, on
 * the first call of a session: enabling the feature in Settings is the user's
 * consent, and Stop plus the host's cooldown is how they take it back.
 *
 * The tool is registered as a local tool whose permission evaluation runs in
 * host-core first (`tools.execute`, the `GenerateImages` shape), so reaching
 * this code already means the host authorised the call.
 */

export type ComputerUseLaunchResolver = (
  binding: { providerId: string; modelId: string },
  sessionId: string,
) => Promise<RuntimeProviderConfig | null>;

function failure(errorCode: string, message: string): LocalToolResult {
  return {
    ok: false,
    isError: true,
    errorCode,
    content: { kind: "computer-use-error", errorCode, message },
  };
}

/** Host refusals arrive as `errorCode`; the loop reads `code`. */
function coded(error: unknown): Error & { code: string } {
  const errorCode =
    error && typeof error === "object" && "errorCode" in error
      ? (error as { errorCode?: unknown }).errorCode
      : undefined;
  const message = error instanceof Error ? error.message : String(error);
  return Object.assign(new Error(message), {
    code: typeof errorCode === "string" && errorCode.startsWith("COMPUTER_")
      ? errorCode
      : "COMPUTER_ACTION_REJECTED",
  });
}

/** What the model is sent. Images ride along only under a pixel grant. */
function decisionContext(request: DecisionRequest): Context {
  const text = [
    `Task: ${request.instruction}`,
    "",
    request.observation,
    "",
    "Steps so far:",
    request.history,
    "",
    "Answer with one JSON object.",
  ].join("\n");
  return {
    systemPrompt: request.system,
    messages: [
      {
        role: "user",
        content: request.capture
          ? [
              { type: "text", text },
              { type: "image", data: request.capture.base64, mimeType: request.capture.mimeType },
            ]
          : text,
        timestamp: Date.now(),
      },
    ],
  } as Context;
}

export function createComputerUseTool(options: {
  getHost: () => Pick<HostProcess, "call"> | null;
  /** Builds a provider config for the user's computer-use binding. */
  resolveProvider: ComputerUseLaunchResolver;
  /** Falls back to the active conversation model when no dedicated binding is configured. */
  resolveFallbackProvider?: (sessionId: string) => Promise<RuntimeProviderConfig | null>;
  /** Reads platform capabilities including app/OS Accessibility status. */
  readCapabilities?: () => Promise<ComputerCapabilities | null>;
  /** Prompts the user in-app to enable computer use and/or grant OS Accessibility permission. */
  requestConsent?: (input: {
    reason: ComputerConsentReason;
    instruction: string;
    capabilities: ComputerCapabilities;
    signal: AbortSignal;
  }) => Promise<ComputerConsentDecision>;
  overlay: Pick<ComputerCursorOverlay, "apply">;
  onStep?: (step: ComputerStepRecord & { sessionId: string }) => void;
  onGrant?: (grant: ComputerGrantView | null) => void;
  /** Injected in tests so the loop runs without a provider. */
  complete?: typeof completeOneShot;
  capture?: typeof captureGrantedWindow;
  log?: (message: string, data?: Record<string, unknown>) => void;
}): LocalToolHandler {
  return async ({ sessionId, args, signal }) => {
    let input: ReturnType<typeof validateComputerToolArgs>;
    try {
      input = validateComputerToolArgs(args);
    } catch (error) {
      return failure("INVALID_ARGUMENT", error instanceof Error ? error.message : "Invalid arguments.");
    }

    const host = options.getHost();
    if (!host) return failure("HOST_UNAVAILABLE", "Host unavailable.");

    let settings = await host.call<AppSettings>("settings.get");
    let computerUse = settings.computerUse;
    let enabled = computerUse?.enabled === true;

    const capabilities = options.readCapabilities
      ? await options.readCapabilities().catch(() => null)
      : null;
    const needsOsPermission = Boolean(
      capabilities &&
        capabilities.platform === "darwin" &&
        capabilities.backend === "macos-ax" &&
        capabilities.accessibility !== "granted",
    );

    if (
      (!enabled || needsOsPermission) &&
      options.requestConsent &&
      capabilities &&
      capabilities.backend !== "unsupported"
    ) {
      const reason: ComputerConsentReason =
        !enabled && needsOsPermission
          ? "enable-and-os-permission"
          : !enabled
            ? "enable"
            : "os-permission";
      const decision = await options.requestConsent({
        reason,
        instruction: input.instruction,
        capabilities,
        signal,
      });
      if (signal.aborted) {
        return failure("TURN_ABORTED", "The computer-use run was stopped.");
      }
      if (decision !== "approved") {
        return failure(
          !enabled ? "COMPUTER_DISABLED" : "COMPUTER_OS_PERMISSION_MISSING",
          !enabled
            ? "The user declined to enable computer use."
            : "The user cancelled the macOS Accessibility permission prompt.",
        );
      }
      settings = await host.call<AppSettings>("settings.get");
      computerUse = settings.computerUse;
      enabled = computerUse?.enabled === true;
    }

    if (!enabled) {
      return failure(
        "COMPUTER_DISABLED",
        "Computer use is off. The user enables it in Settings > Computer use; it cannot be enabled from here.",
      );
    }
    const binding = computerUse?.model;
    if ((!binding?.providerId || !binding?.modelId) && !options.resolveFallbackProvider) {
      return failure(
        "COMPUTER_NOT_CONFIGURED",
        "Computer use has no model configured. The user picks one in Settings > Computer use. Do not substitute the conversation model.",
      );
    }

    const described = await host.call<{ grant: ComputerGrantView | null }>("computer.grantDescribe", {});
    const existing =
      described.grant && described.grant.state === "active" ? described.grant : null;
    if (existing && existing.sessionId !== sessionId) {
      return failure(
        "COMPUTER_GRANT_IN_USE",
        "Another session holds the active computer-use grant.",
      );
    }
    let grant = existing;
    let mintedGrant = false;
    if (!grant) {
      // The host decides what this covers and which windows it refuses; the
      // only things carried from here are the user's own settings.
      try {
        grant = await host.call<ComputerGrantView>("computer.grantCreate", {
          sessionId,
          origin: "agent",
          ...(computerUse?.defaultInputPolicy ? { inputPolicy: computerUse.defaultInputPolicy } : {}),
          capture: computerUse?.defaultCapture ?? COMPUTER_USE_DEFAULTS.capture,
          ...(typeof computerUse?.actionBudget === "number" ? { actionBudget: computerUse.actionBudget } : {}),
          ...(computerUse?.idleExpiryMs ? { idleExpiryMs: computerUse.idleExpiryMs } : {}),
        });
        mintedGrant = true;
        options.onGrant?.(grant);
      } catch (error) {
        const refusal = coded(error);
        return failure(
          refusal.code,
          refusal.code === "COMPUTER_STOPPED_BY_USER"
            ? "The user stopped computer use. Do not retry; tell them what you were about to do and let them decide."
            : `Computer use could not start: ${refusal.message}`,
        );
      }
    }

    const provider =
      binding?.providerId && binding?.modelId
        ? await options.resolveProvider(
            { providerId: binding.providerId, modelId: binding.modelId },
            sessionId,
          )
        : options.resolveFallbackProvider
          ? await options.resolveFallbackProvider(sessionId)
          : null;
    if (!provider) {
      if (mintedGrant) {
        await host.call("computer.grantRevoke", { reason: "completed" }).catch(() => undefined);
        options.onGrant?.(null);
      }
      return failure(
        "COMPUTER_NOT_CONFIGURED",
        "The configured computer-use model is unavailable. The user updates it in Settings > Computer use.",
      );
    }

    const complete = options.complete ?? completeOneShot;
    const capture = options.capture ?? captureGrantedWindow;

    const active = grant;
    const observe = async (targetId?: string): Promise<Observation> => {
      signal.throwIfAborted();
      try {
        // `inspect` is what binds a window, so it runs first and the grant is
        // read back afterwards: the view must describe the window whose
        // elements this observation carries, not the one before the switch.
        const inspection = await host.call<ComputerInspection>("computer.inspect", {
          grantId: active.grantId,
          sessionId,
          ...(targetId ? { targetId } : {}),
        });
        const current = await host.call<{ grant: ComputerGrantView | null }>(
          "computer.grantDescribe",
          {},
        );
        const live = current.grant;
        if (!live || live.state !== "active" || live.grantId !== active.grantId) {
          throw Object.assign(new Error("the grant is no longer active"), {
            code: "COMPUTER_GRANT_EXPIRED",
          });
        }
        options.onGrant?.(live);
        // A window grant sees only itself; a desktop grant is shown the rest of
        // the screen, refusals included, so a switch is an informed choice.
        const windows =
          live.scope === "window"
            ? undefined
            : await host
                .call<{ targets: ComputerTarget[] }>("computer.listTargets", {})
                .then((result) => result.targets)
                // A window list that cannot be read is a smaller observation,
                // never a failed step: the current window is still inspectable.
                .catch(() => undefined);
        const pixels =
          live.capture === "a11y-and-pixels"
            ? await capture({ targetId: live.targetId, bounds: live.bounds, log: options.log })
            : undefined;
        return {
          grant: live,
          inspection,
          ...(windows ? { windows } : {}),
          ...(pixels ? { capture: pixels } : {}),
        };
      } catch (error) {
        throw coded(error);
      }
    };

    const act = async (action: Parameters<typeof host.call>[1], expectedRevision: number) => {
      signal.throwIfAborted();
      try {
        return await host.call<ComputerActResult>("computer.act", {
          grantId: active.grantId,
          sessionId,
          expectedRevision,
          action,
        });
      } catch (error) {
        throw coded(error);
      }
    };

    const decide = async (request: DecisionRequest): Promise<string> => {
      signal.throwIfAborted();
      const result = await complete(provider, decisionContext(request), "off", {
        sessionId,
        signal,
        maxOutputTokens: 1_024,
      });
      return result.text ?? "";
    };

    let result: ComputerRunResult;
    try {
      result = await runComputerLoop(
        {
          instruction: input.instruction,
          ...(input.maxSteps === undefined ? {} : { maxSteps: input.maxSteps }),
          ...(input.observeOnly === undefined ? {} : { observeOnly: input.observeOnly }),
        },
        {
          observe,
          act: (action, expectedRevision) =>
            act(action as Parameters<typeof host.call>[1], expectedRevision),
          decide,
          onStep: (step) => options.onStep?.({ ...step, sessionId }),
          onCursor: (event: ComputerCursorEvent) => options.overlay.apply(event),
        },
      );
    } catch (error) {
      // The loop reports its own refusals; reaching here means the provider or
      // an abort failed, which must not look like a completed task.
      const aborted = signal.aborted;
      return failure(
        aborted ? "TURN_ABORTED" : "COMPUTER_ACTION_REJECTED",
        aborted
          ? "The computer-use run was stopped."
          : `The computer-use model could not be reached: ${
              error instanceof Error ? error.message : String(error)
            }`,
      );
    } finally {
      // Release the grant as soon as this run ends so the status bar and overlay
      // close immediately. Using `reason: "completed"` avoids triggering the
      // user-Stop cooldown.
      options.overlay.apply({ kind: "hide", grantId: active.grantId });
      await host.call("computer.grantRevoke", { reason: "completed" }).catch(() => undefined);
      options.onGrant?.(null);
    }

    const lines = [
      result.summary,
      result.question ? `Question for the user: ${result.question}` : undefined,
      result.outcome === "needs-user"
        ? "Relay this question to the user; do not answer it on their behalf."
        : undefined,
      result.outcome === "step-limit"
        ? "Call Computer again only if the user still wants the task finished."
        : undefined,
    ].filter((line): line is string => Boolean(line));

    if (result.outcome === "failed" || result.outcome === "revoked" || result.outcome === "expired") {
      return failure(result.errorCode ?? "COMPUTER_ACTION_REJECTED", lines.join(" "));
    }
    return {
      ok: true,
      content: {
        kind: "computer-use-result",
        outcome: result.outcome,
        summary: lines.join(" "),
        steps: result.steps,
        ...(result.question ? { question: result.question } : {}),
      },
    };
  };
}
