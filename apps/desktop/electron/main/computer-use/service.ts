import { completeOneShot, type RuntimeProviderConfig } from "@pi-desktop/agent-runtime";
import {
  runComputerLoop,
  type DecisionRequest,
  type Observation,
  type ObserveOptions,
} from "@pi-desktop/computer-use";
import {
  COMPUTER_MAX_NODES,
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
  type ComputerLaunchableApp,
  type ComputerNode,
  type ComputerOcrBox,
  type ComputerOpenAppResult,
  type ComputerRunResult,
  type ComputerStepRecord,
  type ComputerTarget,
} from "@pi-desktop/shared";
import type { Context } from "@earendil-works/pi-ai";
import type { LocalToolHandler, LocalToolResult } from "../agent-sidecar";
import type { HostProcess } from "../host-process";
import { captureGrantedWindow, diagnoseCaptureUnavailable } from "./capture";
import { createGoalReviewer } from "./goal-reviewer";
import type { ComputerCursorOverlay } from "./cursor-overlay";
import { defaultComputerTakeover, type ComputerTakeoverController } from "./takeover";
import { mergeOcrNodes, shouldRunOcrFallback } from "./vision";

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
 * consent, and Stop plus the host's cooldown is how they take it back. When
 * no non-StarAI window is open yet, the loop starts in launch-ready desktop
 * mode so the model can invoke `open_app` / `open_url` directly and bind the
 * newly opened window.
 */

export type ComputerUseLaunchResolver = (
  sessionId: string,
) => Promise<(RuntimeProviderConfig & { supportsVision: boolean }) | null>;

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

function abortableWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(Object.assign(new Error("aborted"), { code: "TURN_ABORTED" }));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error("aborted"), { code: "TURN_ABORTED" }));
    };
    signal.addEventListener("abort", onAbort, { once: true });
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

function emptyDesktopObservation(
  sessionId: string,
  captureMode: ComputerGrantView["capture"],
  actionBudget: number | null,
  windows?: ComputerTarget[],
  apps?: ComputerLaunchableApp[],
): Observation {
  const nowIso = new Date().toISOString();
  const emptyBounds = { x: 0, y: 0, width: 0, height: 0 };
  const grant: ComputerGrantView = {
    grantId: "",
    revision: 0,
    scope: "desktop",
    targetId: "",
    targetLabel: "Desktop",
    appKey: "",
    bounds: emptyBounds,
    inputPolicy: COMPUTER_USE_DEFAULTS.inputPolicy,
    capture: captureMode,
    remainingBudget: actionBudget,
    sessionId,
    createdAt: nowIso,
    expiresAt: nowIso,
    state: "active",
  };
  return {
    grant,
    inspection: {
      grantId: "",
      revision: 0,
      bounds: emptyBounds,
      fidelity: "none",
      nodes: [],
      truncated: false,
      secureInput: false,
    },
    ...(windows ? { windows } : {}),
    ...(apps ? { apps } : {}),
  };
}

export function createComputerUseTool(options: {
  getHost: () => Pick<HostProcess, "call"> | null;
  /** Resolve the conversation's effective model once, for planning and review. */
  resolveProvider: ComputerUseLaunchResolver;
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
  takeover?: ComputerTakeoverController;
  log?: (message: string, data?: Record<string, unknown>) => void;
}): LocalToolHandler {
  const takeover = options.takeover ?? defaultComputerTakeover;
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
    const provider = await options.resolveProvider(sessionId).catch(() => {
      options.log?.("Could not resolve the current conversation model for computer use");
      return null;
    });
    if (signal.aborted) return failure("TURN_ABORTED", "The computer-use run was stopped.");
    if (!provider) {
      return failure("COMPUTER_NOT_CONFIGURED", "The current conversation model is unavailable. Check Settings > Models.");
    }
    const captureMode = provider.supportsVision
      ? computerUse?.defaultCapture ?? COMPUTER_USE_DEFAULTS.capture
      : "a11y-only";
    const configuredBudget = typeof computerUse?.actionBudget === "number" ? computerUse.actionBudget : null;

    const mintGrant = async (targetId?: string): Promise<ComputerGrantView> => {
      const minted = await host.call<ComputerGrantView>("computer.grantCreate", {
        sessionId,
        origin: "agent",
        ...(targetId ? { targetId } : {}),
        ...(computerUse?.defaultInputPolicy ? { inputPolicy: computerUse.defaultInputPolicy } : {}),
        capture: captureMode,
        ...(typeof computerUse?.actionBudget === "number" ? { actionBudget: computerUse.actionBudget } : {}),
        ...(computerUse?.idleExpiryMs ? { idleExpiryMs: computerUse.idleExpiryMs } : {}),
      });
      options.onGrant?.(minted);
      return minted;
    };

    const described = await host.call<{ grant: ComputerGrantView | null }>("computer.grantDescribe", {});
    const existing =
      described.grant && described.grant.state === "active" ? described.grant : null;
    if (existing && existing.sessionId !== sessionId) {
      return failure(
        "COMPUTER_GRANT_IN_USE",
        "Another session holds the active computer-use grant.",
      );
    }

    let activeGrant: ComputerGrantView | null = existing;
    if (!activeGrant) {
      try {
        activeGrant = await mintGrant();
      } catch (error) {
        const refusal = coded(error);
        // When no third-party window is open yet on the desktop, allow entering
        // launch-ready mode so the model can invoke `open_app` / `open_url`
        // directly (e.g. "open WeChat on the desktop").
        if (refusal.code !== "COMPUTER_SCOPE_VIOLATION" || input.observeOnly) {
          return failure(
            refusal.code,
            refusal.code === "COMPUTER_STOPPED_BY_USER"
              ? "The user stopped computer use. Do not retry; tell them what you were about to do and let them decide."
              : `Computer use could not start: ${refusal.message}`,
          );
        }
      }
    }

    const complete = options.complete ?? completeOneShot;
    const capture = options.capture ?? captureGrantedWindow;

    // Cache discovered desktop shortcuts / Start Menu apps once per run so
    // the model always knows what apps can be opened directly via `open_app`.
    let cachedApps: ComputerLaunchableApp[] | undefined;
    const loadApps = async (): Promise<ComputerLaunchableApp[] | undefined> => {
      if (cachedApps !== undefined) return cachedApps;
      const result = await host
        .call<{ apps: ComputerLaunchableApp[] }>("computer.listApps", {})
        .then((res) => res.apps)
        .catch(() => undefined);
      cachedApps = result && result.length > 0 ? result : [];
      return cachedApps.length > 0 ? cachedApps : undefined;
    };

    // Reuse OCR boxes from the matching full-window revision during zoomed crops
    // so zoomed observations preserve the exact same `[mark]` numbering.
    let lastOcrCache:
      | { targetId: string; revision: number; boxes: ComputerOcrBox[] }
      | undefined;

    const observe = async (
      targetId?: string,
      observeOptions?: ObserveOptions,
    ): Promise<Observation> => {
      while (takeover.isPaused()) await takeover.waitIfPaused(signal);
      signal.throwIfAborted();
      try {
        if (!activeGrant) {
          // Try minting a real desktop grant now (e.g., right after `open_app`
          // opened a window, or if a window appeared).
          try {
            activeGrant = await mintGrant(targetId);
          } catch (error) {
            const refusal = coded(error);
            if (refusal.code !== "COMPUTER_SCOPE_VIOLATION") {
              throw refusal;
            }
            const [windows, apps] = await Promise.all([
              host
                .call<{ targets: ComputerTarget[] }>("computer.listTargets", {})
                .then((res) => res.targets)
                .catch(() => undefined),
              loadApps(),
            ]);
            return emptyDesktopObservation(sessionId, captureMode, configuredBudget, windows, apps);
          }
        }

        const currentActive = activeGrant;
        // `inspect` is what binds a window, so it runs first and the grant is
        // read back afterwards: the view must describe the window whose
        // elements this observation carries, not the one before the switch.
        const rawInspection = await host.call<ComputerInspection>("computer.inspect", {
          grantId: currentActive.grantId,
          sessionId,
          ...(targetId ? { targetId } : {}),
        });
        const current = await host.call<{ grant: ComputerGrantView | null }>(
          "computer.grantDescribe",
          {},
        );
        const live = current.grant;
        if (!live || live.state !== "active" || live.grantId !== currentActive.grantId) {
          throw Object.assign(new Error("the grant is no longer active"), {
            code: "COMPUTER_GRANT_EXPIRED",
          });
        }
        if (rawInspection.secureInput) {
          throw Object.assign(new Error("secure input is active"), { errorCode: "COMPUTER_SECURE_INPUT_REFUSED" });
        }
        activeGrant = live;
        options.onGrant?.(live);
        // A window grant sees only itself; a desktop grant is shown the rest of
        // the screen (minimized and refusals included) plus launchable apps.
        const [windows, apps] =
          live.scope === "window" || observeOptions?.forReview
            ? [undefined, undefined]
            : await Promise.all([
                host
                  .call<{ targets: ComputerTarget[] }>("computer.listTargets", {})
                  .then((result) => result.targets)
                  .catch(() => undefined),
                loadApps(),
              ]);

        let inspection: ComputerInspection = rawInspection;
        let ocrCount = 0;
        const zoomRect = observeOptions?.zoomRect;

        if (
          zoomRect
          && lastOcrCache
          && lastOcrCache.targetId === live.targetId
          && lastOcrCache.revision === rawInspection.revision
          && !rawInspection.secureInput
        ) {
          const merged = mergeOcrNodes(
            rawInspection.nodes,
            lastOcrCache.boxes,
            live.bounds,
            COMPUTER_MAX_NODES,
          );
          if (merged.addedCount > 0) {
            inspection = { ...rawInspection, nodes: merged.nodes };
            ocrCount = merged.addedCount;
          }
        }

        const canCapture = captureMode === "a11y-and-pixels" && live.capture === "a11y-and-pixels";
        const wantOcr =
          canCapture && !zoomRect && !observeOptions?.forReview
          && shouldRunOcrFallback(rawInspection);
        if (!zoomRect && !wantOcr) {
          lastOcrCache = undefined;
        }

        const enrichNodes = wantOcr
          ? async (cleanPngBase64: string): Promise<readonly ComputerNode[] | undefined> => {
              const ocrResult = await host
                .call<{ boxes: ComputerOcrBox[] }>("computer.ocr", {
                  grantId: live.grantId,
                  sessionId,
                  pngBase64: cleanPngBase64,
                })
                .catch(() => undefined);
              const boxes = ocrResult?.boxes;
              if (!boxes || boxes.length === 0) {
                lastOcrCache = undefined;
                return undefined;
              }
              lastOcrCache = { targetId: live.targetId, revision: rawInspection.revision, boxes };
              const merged = mergeOcrNodes(
                rawInspection.nodes,
                boxes,
                live.bounds,
                COMPUTER_MAX_NODES,
              );
              if (merged.addedCount > 0) {
                inspection = { ...rawInspection, nodes: merged.nodes };
                ocrCount = merged.addedCount;
                return merged.nodes;
              }
              return undefined;
            }
          : undefined;

        const pixels = canCapture
          ? await capture({
              targetId: live.targetId,
              bounds: live.bounds,
              ...(observeOptions?.forReview ? {} : { nodes: inspection.nodes }),
              ...(zoomRect ? { zoomRect } : {}),
              ...(enrichNodes ? { enrichNodes } : {}),
              log: options.log,
            })
          : undefined;
        const captureUnavailableReason = canCapture && !pixels
          ? diagnoseCaptureUnavailable()
          : undefined;
        return {
          grant: live,
          inspection,
          ...(windows ? { windows } : {}),
          ...(apps ? { apps } : {}),
          ...(pixels
            ? {
                capture: {
                  mimeType: pixels.mimeType,
                  base64: pixels.base64,
                  ...(pixels.width !== undefined ? { width: pixels.width } : {}),
                  ...(pixels.height !== undefined ? { height: pixels.height } : {}),
                },
                ...(pixels.frameSignature ? { frameSignature: pixels.frameSignature } : {}),
              }
            : {}),
          ...(zoomRect ? { zoomRect } : {}),
          ...(ocrCount > 0 ? { ocrCount } : {}),
          ...(captureUnavailableReason ? { captureUnavailableReason } : {}),
        };
      } catch (error) {
        throw coded(error);
      }
    };

    const act = async (action: Parameters<typeof host.call>[1], expectedRevision: number) => {
      // The loop checks the generation immediately before dispatch. Do not
      // yield here: an action must never be queued across human takeover.
      if (takeover.isPaused()) throw new Error("Computer input is paused");
      signal.throwIfAborted();
      if (!activeGrant) {
        throw Object.assign(new Error("no active grant"), { code: "COMPUTER_NO_GRANT" });
      }
      try {
        return await host.call<ComputerActResult>("computer.act", {
          grantId: activeGrant.grantId,
          sessionId,
          expectedRevision,
          action,
        });
      } catch (error) {
        throw coded(error);
      }
    };

    const openApp = async (app: string): Promise<ComputerOpenAppResult> => {
      if (takeover.isPaused()) throw new Error("Computer input is paused");
      signal.throwIfAborted();
      try {
        return await host.call<ComputerOpenAppResult>("computer.openApp", {
          sessionId,
          app,
        });
      } catch (error) {
        throw coded(error);
      }
    };

    const openUrl = async (url: string): Promise<ComputerOpenAppResult> => {
      if (takeover.isPaused()) throw new Error("Computer input is paused");
      signal.throwIfAborted();
      try {
        return await host.call<ComputerOpenAppResult>("computer.openUrl", {
          sessionId,
          url,
        });
      } catch (error) {
        throw coded(error);
      }
    };

    const decide = async (request: DecisionRequest, onText?: (text: string) => void): Promise<string> => {
      signal.throwIfAborted();
      // One observation owns one request. Taking the wheel cancels inference,
      // not the tool call: the loop will re-observe when the user resumes.
      const stale = new AbortController();
      const requestSignal = AbortSignal.any([signal, stale.signal]);
      const unsubscribe = takeover.subscribe(paused => {
        if (paused) stale.abort();
      });
      if (takeover.isPaused()) {
        unsubscribe();
        return "";
      }
      try {
        const result = await complete(provider, decisionContext(request), "off", {
          sessionId,
          signal: requestSignal,
          maxOutputTokens: 1_024,
          onText: (text) => {
            if (!requestSignal.aborted) onText?.(text);
          },
        });
        signal.throwIfAborted();
        return result.text ?? "";
      } catch (error) {
        // The generation check discards this turn before any input or retry.
        if (stale.signal.aborted && !signal.aborted) return "";
        throw error;
      } finally {
        unsubscribe();
      }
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
          platform: capabilities?.platform ?? process.platform,
          takeoverGeneration: takeover.generation,
          act: (action, expectedRevision) =>
            act(action as Parameters<typeof host.call>[1], expectedRevision),
          openApp,
          openUrl,
          wait: (ms) => abortableWait(ms, signal),
          decide,
          ...(captureMode === "a11y-and-pixels" && (!activeGrant || activeGrant.capture === "a11y-and-pixels") ? {
            verifyGoal: createGoalReviewer({
              provider, host, sessionId, signal, complete, log: options.log, takeoverGeneration: takeover.generation,
            }),
          } : {}),
          onStep: (step) => options.onStep?.({ ...step, sessionId }),
          onCursor: (event: ComputerCursorEvent) => options.overlay.apply(event),
        },
      );
      signal.throwIfAborted();
    } catch (error) {
      const aborted = signal.aborted;
      return failure(
        aborted ? "TURN_ABORTED" : "COMPUTER_ACTION_REJECTED",
        aborted
          ? "The computer-use run was stopped."
          : `The conversation model could not be reached: ${
              error instanceof Error ? error.message : String(error)
            }`,
      );
    } finally {
      takeover.reset();
      if (activeGrant) {
        options.overlay.apply({ kind: "hide", grantId: activeGrant.grantId });
        await host.call("computer.grantRevoke", { reason: "completed" }).catch(() => undefined);
      }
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
