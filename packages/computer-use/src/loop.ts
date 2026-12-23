/**
 * The bounded perceive-decide-act loop (ADR 0342 §9).
 *
 * Electron-independent on purpose: everything the loop needs — observing,
 * acting, launching apps/URLs, asking the bound model, drawing the cursor —
 * arrives as an injected dependency, so the schema, validation, step limits,
 * and stop conditions are testable without a provider, window, or running app.
 *
 * The loop decides nothing about authority. It cannot widen a scope, raise a
 * budget, or retry past a refusal: the host re-checks every action anyway, and
 * a refusal here is final for that step.
 */
import {
  COMPUTER_USE_DEFAULTS,
  type ComputerAction,
  type ComputerActResult,
  type ComputerCursorEvent,
  type ComputerNormRect,
  type ComputerOpenAppResult,
  type ComputerRunOutcome,
  type ComputerRunResult,
  type ComputerStepRecord,
} from "@pi-desktop/shared";

import { validateAnswerAction, type ModelAction } from "./answer.js";
import { isOcrNode, matchesFrame, verifyOcrTarget } from "./open-skydive.js";
import { continueFind, quickPlan } from "./skydive-planner.js";
import { cursorPoint, planWithPreview, type Decide } from "./skydive-stream.js";
import { reviewCompletion, type GoalReviewer } from "./goal-review.js";
import { VisualFeedback } from "./visual-feedback.js";
import {
  buildDecisionRequest,
  windowLabel,
  type Observation,
} from "./prompt.js";

export type ObserveOptions = {
  /** Request a high-resolution crop of this normalized 0..1000 sub-region. */
  zoomRect?: ComputerNormRect;
  /** A clean, unannotated window capture for the read-only reviewer. */
  forReview?: boolean;
};

export type ComputerLoopDeps = {
  /**
   * Fresh accessibility tree, grant view, window list, launchable app list,
   * and capture when pixels are allowed. A `targetId` asks the host to bind
   * (and restore/focus) that window first; the host re-applies every refusal.
   */
  observe: (targetId?: string, options?: ObserveOptions) => Promise<Observation>;
  /** Increments on human takeover, including pauses entirely inside inference. */
  takeoverGeneration?: () => number;
  /** One host action. It throws a coded error when the host refuses. */
  act: (action: ComputerAction, expectedRevision: number) => Promise<ComputerActResult>;
  /** Launch or focus a desktop shortcut / installed application by name. */
  openApp?: (app: string) => Promise<ComputerOpenAppResult>;
  /** Open an http/https URL in the user's browser and bind to it. */
  openUrl?: (url: string) => Promise<ComputerOpenAppResult>;
  /** Pause briefly while an app launches or UI settles. */
  wait?: (ms: number) => Promise<void>;
  /** Delay between consecutive actions inside a `batch` (default 80ms). */
  batchStepDelayMs?: number;
  /** Native platform of the host, not a value supplied by the model. */
  platform?: string;
  /** Text events can preview a target. Only the returned answer may act. */
  decide: Decide;
  /** Only supplied for a vision-capable session with screenshot permission. */
  verifyGoal?: GoalReviewer;
  onStep?: (step: ComputerStepRecord) => void;
  onCursor?: (event: ComputerCursorEvent) => void;
};

export type ComputerLoopInput = {
  instruction: string;
  maxSteps?: number;
  observeOnly?: boolean;
};

/** Consecutive unusable model answers before the loop gives up. */
const MAX_INVALID_ANSWERS = 2;
/** Consecutive identical refusals before the loop stops trying. */
const MAX_REPEATED_REFUSALS = 2;
/** Default pause between actions inside one `batch` so focus settles cleanly. */
const DEFAULT_BATCH_STEP_DELAY_MS = 80;

/**
 * Outcomes that end the run whatever step produced them: the grant itself is
 * gone, so there is nothing left to retry against.
 */
const GRANT_LEVEL_OUTCOMES: ReadonlySet<ComputerRunOutcome> = new Set<ComputerRunOutcome>([
  "revoked",
  "expired",
  "budget-exhausted",
]);

/** Outcomes a host refusal maps to, so the caller sees why work stopped. */
const TERMINAL_CODES: Record<string, ComputerRunOutcome> = {
  COMPUTER_GRANT_EXPIRED: "expired",
  COMPUTER_NO_GRANT: "revoked",
  COMPUTER_GRANT_IN_USE: "revoked",
  COMPUTER_BUDGET_EXHAUSTED: "budget-exhausted",
  COMPUTER_SELF_TARGET_REFUSED: "failed",
  COMPUTER_SECURE_INPUT_REFUSED: "failed",
  COMPUTER_TARGET_DENYLISTED: "failed",
  COMPUTER_PLATFORM_UNSUPPORTED: "failed",
  COMPUTER_OS_PERMISSION_MISSING: "failed",
  COMPUTER_TARGET_ELEVATED: "failed",
  COMPUTER_SCOPE_VIOLATION: "failed",
};

function errorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.startsWith("COMPUTER_")) return code;
  }
  return "COMPUTER_ACTION_REJECTED";
}

/** A short, value-free description of what a step acted on. */
function describeTarget(action: ComputerAction, label?: string): string | undefined {
  if (label) return label;
  if (action.uid) return `element ${action.uid}`;
  if (action.point) return `point ${Math.round(action.point.x)},${Math.round(action.point.y)}`;
  return undefined;
}

function summarize(
  outcome: ComputerRunOutcome,
  steps: readonly ComputerStepRecord[],
  modelSummary?: string,
  errorCodeValue?: string,
): string {
  // Reading/waiting/zooming is not doing: observations, window switches, zooms,
  // and waits never appear as something the agent changed on the user's machine.
  const ran = steps.filter(
    (step) =>
      step.action !== "observe"
      && step.action !== "done"
      && step.action !== "ask"
      && step.action !== "switch"
      && step.action !== "wait"
      && step.action !== "zoom",
  );
  const done = ran.filter((step) => step.ok);
  const lines: string[] = [];
  lines.push(
    ran.length === 0
      ? "No action was dispatched."
      : `Dispatched ${done.length} of ${ran.length} action${ran.length === 1 ? "" : "s"}: ${done
          .map((step) => (step.target ? `${step.action} on ${step.target}` : step.action))
          .join("; ") || "none succeeded"}.`,
  );
  switch (outcome) {
    case "done":
      break;
    case "step-limit":
      lines.push("Stopped at the step limit for this call; the task may be unfinished.");
      break;
    case "budget-exhausted":
      lines.push("Stopped because the grant's action budget ran out.");
      break;
    case "revoked":
      lines.push("Stopped because the grant was revoked or is no longer held by this session.");
      break;
    case "expired":
      lines.push("Stopped because the grant expired.");
      break;
    case "needs-user":
      lines.push("Stopped to ask the user a question.");
      break;
    case "failed":
      if (errorCodeValue === "COMPUTER_TARGET_ELEVATED") {
        lines.push(
          "Stopped because the target window runs with Administrator privileges (COMPUTER_TARGET_ELEVATED). Relaunch StarAI as Administrator in Settings > Behavior > Computer use, or run the target app without Administrator privileges.",
        );
      } else {
        lines.push(`Stopped after a refusal${errorCodeValue ? ` (${errorCodeValue})` : ""}.`);
      }
      break;
  }
  if (modelSummary) {
    // Labelled, length-bounded, and parsed — never pasted in as the result.
    lines.push(`Model's account: ${modelSummary}`);
  }
  return lines.join(" ");
}

function defaultWait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runComputerLoop(
  input: ComputerLoopInput,
  deps: ComputerLoopDeps,
): Promise<ComputerRunResult> {
  const steps: ComputerStepRecord[] = [];
  // Unlimited unless the caller explicitly provides a positive step cap.
  // Any finite grant budget, idle expiry, refusal guards, and user Stop still apply.
  const maxSteps =
    input.maxSteps === undefined
      ? COMPUTER_USE_DEFAULTS.maxStepsPerCall ?? Number.POSITIVE_INFINITY
      : Math.max(1, Math.trunc(input.maxSteps));
  let invalidAnswers = 0;
  let lastRefusal: string | undefined;
  let repeatedRefusals = 0;
  let index = 0;
  let activeZoomRect: ComputerNormRect | undefined;
  let feedback = new VisualFeedback();
  let generation = deps.takeoverGeneration?.();
  const interrupted = () => generation !== deps.takeoverGeneration?.();
  // One initial review and one retry, including calls interrupted by takeover.
  let reviewsRemaining = 2;

  const record = (step: ComputerStepRecord) => {
    steps.push(step);
    deps.onStep?.(step);
  };

  const trackFullObservation = (next: Observation) => feedback.track(next);

  type DispatchOutcome =
    | { kind: "ok"; actResult: ComputerActResult; step: ComputerStepRecord }
    | { kind: "invalid"; reason: string }
    | { kind: "interrupted" }
    | { kind: "refused"; code: string; terminal?: ComputerRunOutcome };

  const dispatchSingleAction = async (
    rawAction: ModelAction,
    note?: string,
  ): Promise<DispatchOutcome> => {
    const validated = validateAnswerAction(rawAction, observation.inspection, activeZoomRect);
    if (!validated.ok) {
      record({
        index,
        action: rawAction.kind,
        ok: false,
        errorCode: "COMPUTER_ACTION_REJECTED",
        target: validated.reason,
        ...(note ? { note } : {}),
      });
      return { kind: "invalid", reason: validated.reason };
    }

    const target = describeTarget(validated.action, validated.node?.label);
    const point = cursorPoint(observation, validated);

    if (feedback.isRepeat(observation, validated.action, point)) {
      const reason = "Blocked repeat click on an unchanged screen. Inspect the result or ask the user.";
      record({ index, action: rawAction.kind, ok: false, errorCode: "COMPUTER_ACTION_REJECTED", target: reason });
      return { kind: "invalid", reason };
    }

    if (point) {
      deps.onCursor?.({
        kind: "move",
        grantId: observation.grant.grantId,
        x: point.x,
        y: point.y,
        ...(target ? { label: target } : {}),
      });
    }

    try {
      if (validated.node && isOcrNode(validated.node) && validated.action.point) {
        const verified = await verifyOcrTarget(validated.node, observation, deps.observe);
        if (interrupted()) return { kind: "interrupted" };
        if (!verified) {
          const reason = "OCR target changed, ambiguous or unavailable; inspect again before acting";
          record({ index, action: rawAction.kind, ok: false, errorCode: "COMPUTER_ACTION_REJECTED", target: reason });
          return { kind: "invalid", reason };
        }
      }
      if (interrupted()) return { kind: "interrupted" };
      const actResult = await deps.act(validated.action, observation.inspection.revision);
      feedback.dispatched(observation, validated.action, point);
      if (point && validated.action.kind !== "hover") {
        deps.onCursor?.(
          validated.action.kind === "set_value"
            ? {
                kind: "type",
                grantId: observation.grant.grantId,
                x: point.x,
                y: point.y,
                chars: validated.action.text?.length ?? 0,
              }
            : {
                kind: "press",
                grantId: observation.grant.grantId,
                x: point.x,
                y: point.y,
                action: validated.action.kind,
              },
        );
      }
      const step: ComputerStepRecord = {
        index,
        action: validated.action.kind,
        ok: true,
        ...(target ? { target } : {}),
        ...(note ? { note } : {}),
      };
      record(step);
      repeatedRefusals = 0;
      lastRefusal = undefined;
      return { kind: "ok", actResult, step };
    } catch (error) {
      const code = errorCode(error);
      record({
        index,
        action: validated.action.kind,
        ok: false,
        errorCode: code,
        ...(target ? { target } : {}),
        ...(note ? { note } : {}),
      });
      return { kind: "refused", code, terminal: TERMINAL_CODES[code] };
    }
  };

  let observation: Observation;
  try {
    observation = trackFullObservation(await deps.observe());
  } catch (error) {
    const code = errorCode(error);
    return {
      outcome: TERMINAL_CODES[code] ?? "failed",
      summary: summarize("failed", steps, undefined, code),
      steps,
      errorCode: code,
    };
  }

  if (input.observeOnly) {
    record({ index: 0, action: "observe", ok: true });
    const elements = observation.inspection.nodes.length;
    return {
      outcome: "done",
      summary: `Observed ${observation.grant.targetLabel}: ${elements} accessible element${
        elements === 1 ? "" : "s"
      }${observation.inspection.truncated ? " (list truncated)" : ""}${
        observation.inspection.fidelity === "partial" ? ", partial accessibility fidelity" : ""
      }.`,
      steps,
    };
  }

  if (observation.grant.targetId) {
    deps.onCursor?.({ kind: "show", grantId: observation.grant.grantId, bounds: observation.grant.bounds });
  }

  try {
    // Consume a shortcut once. Neither recovery nor takeover may replay it.
    let pending = quickPlan(input.instruction, deps.platform, observation);
    while (index < maxSteps) {
      if (interrupted()) {
        // Resume from a new full frame. Never reuse a crop, a decision or
        // the remainder of a batch from before the user took control.
        generation = deps.takeoverGeneration?.();
        pending = undefined;
        activeZoomRect = undefined;
        feedback = new VisualFeedback();
        invalidAnswers = repeatedRefusals = 0;
        lastRefusal = undefined;
        observation = trackFullObservation(await deps.observe());
        continue;
      }
      const local = pending;
      pending = undefined;
      const allowReview = !!deps.verifyGoal && matchesFrame(observation, observation);
      const parsed = local ? { ok: true as const, answer: local.answer } : await planWithPreview(
        buildDecisionRequest(input.instruction, observation, steps, allowReview), observation,
        deps.decide, interrupted, deps.onCursor,
      );
      if (interrupted()) continue;
      if (!parsed.ok) {
        invalidAnswers += 1;
        record({
          index,
          action: "done",
          ok: false,
          errorCode: "COMPUTER_ACTION_REJECTED",
          target: parsed.reason,
        });
        if (invalidAnswers >= MAX_INVALID_ANSWERS) {
          return {
            outcome: "failed",
            summary: summarize("failed", steps, undefined, "COMPUTER_ACTION_REJECTED"),
            steps,
            errorCode: "COMPUTER_ACTION_REJECTED",
          };
        }
        index += 1;
        continue;
      }
      invalidAnswers = 0;
      const answer = parsed.answer;

      if (answer.kind === "done") {
        const verify = deps.verifyGoal;
        if (!verify) return { outcome: "done", summary: summarize("done", steps, answer.summary), steps };
        const reviewed = await reviewCompletion(input.instruction, observation,
          () => deps.observe(undefined, { forReview: true }), async (request) => {
            if (interrupted()) return '{"verdict":"unknown"}';
            reviewsRemaining -= 1;
            return verify(request);
          });
        if (interrupted() && reviewsRemaining > 0) continue;
        const verdict = interrupted() ? "unknown" : reviewed;
        record({ index, action: "observe", ok: true, target: `Visual review: ${verdict}` });
        if (verdict === "complete") {
          return { outcome: "done", summary: `${summarize("done", steps, answer.summary)} Visual review confirmed the goal.`, steps };
        }
        if (verdict === "incomplete" && reviewsRemaining > 0) {
          index += 1;
          if (index >= maxSteps) break;
          activeZoomRect = undefined;
          observation = trackFullObservation(await deps.observe());
          continue;
        }
        return {
          outcome: "needs-user", summary: summarize("needs-user", steps), steps,
          question: "The visual review could not confirm the requested result. Can you check the current state before I continue?",
        };
      }
      if (answer.kind === "ask") {
        record({ index, action: "ask", ok: true, target: answer.question });
        return {
          outcome: "needs-user",
          summary: summarize("needs-user", steps),
          steps,
          question: answer.question,
        };
      }

      if (answer.kind === "zoom") {
        if (!observation.grant.targetId || observation.grant.capture !== "a11y-and-pixels") {
          const reason = !observation.grant.targetId
            ? "no window is bound yet; call open_app, open_url, or switch first"
            : "zoom requires a11y-and-pixels capture";
          record({
            index,
            action: "zoom",
            ok: false,
            errorCode: "COMPUTER_ACTION_REJECTED",
            target: reason,
            ...(answer.note ? { note: answer.note } : {}),
          });
          repeatedRefusals = reason === lastRefusal ? repeatedRefusals + 1 : 1;
          lastRefusal = reason;
          if (repeatedRefusals >= MAX_REPEATED_REFUSALS) {
            return {
              outcome: "failed",
              summary: summarize("failed", steps, undefined, "COMPUTER_ACTION_REJECTED"),
              steps,
              errorCode: "COMPUTER_ACTION_REJECTED",
            };
          }
          index += 1;
          continue;
        }
        if (answer.reset) {
          activeZoomRect = undefined;
          record({
            index,
            action: "zoom",
            ok: true,
            target: "reset",
            ...(answer.note ? { note: answer.note } : {}),
          });
          index += 1;
          if (index >= maxSteps) break;
          observation = trackFullObservation(await deps.observe());
          repeatedRefusals = 0;
          lastRefusal = undefined;
          continue;
        }
        const rect = answer.rect!;
        activeZoomRect = rect;
        const rectTarget = `${Math.round(rect.x)},${Math.round(rect.y)} ${Math.round(rect.width)}x${Math.round(rect.height)}`;
        record({
          index,
          action: "zoom",
          ok: true,
          target: rectTarget,
          ...(answer.note ? { note: answer.note } : {}),
        });
        index += 1;
        if (index >= maxSteps) break;
        const zoomed = await deps.observe(undefined, { zoomRect: activeZoomRect });
        observation = zoomed.zoomRect ? zoomed : { ...zoomed, zoomRect: activeZoomRect };
        repeatedRefusals = 0;
        lastRefusal = undefined;
        continue;
      }

      if (answer.kind === "wait") {
        const waitFn = deps.wait ?? defaultWait;
        await waitFn(answer.ms);
        if (interrupted()) continue;
        record({
          index,
          action: "wait",
          ok: true,
          target: `${answer.ms}ms`,
          ...(answer.note ? { note: answer.note } : {}),
        });
        index += 1;
        if (index >= maxSteps) break;
        observation = activeZoomRect
          ? await deps.observe(undefined, { zoomRect: activeZoomRect })
          : trackFullObservation(await deps.observe());
        if (observation.grant.targetId) {
          deps.onCursor?.({
            kind: "show",
            grantId: observation.grant.grantId,
            bounds: observation.grant.bounds,
          });
        }
        continue;
      }

      if (answer.kind === "open_app" || answer.kind === "open_url") {
        activeZoomRect = undefined;
        const targetText = answer.kind === "open_app" ? answer.app : answer.url;
        const launcher = answer.kind === "open_app" ? deps.openApp : deps.openUrl;
        if (!launcher) {
          const code = "COMPUTER_PLATFORM_UNSUPPORTED";
          record({
            index,
            action: answer.kind,
            ok: false,
            errorCode: code,
            target: targetText,
            ...(answer.note ? { note: answer.note } : {}),
          });
          repeatedRefusals = code === lastRefusal ? repeatedRefusals + 1 : 1;
          lastRefusal = code;
          if (repeatedRefusals >= MAX_REPEATED_REFUSALS) {
            return {
              outcome: "failed",
              summary: summarize("failed", steps, undefined, code),
              steps,
              errorCode: code,
            };
          }
          index += 1;
          continue;
        }
        try {
          const opened = await launcher(targetText);
          record({
            index,
            action: answer.kind,
            ok: true,
            target: answer.kind === "open_url" ? targetText : (opened.appName || targetText),
            ...(answer.note ? { note: answer.note } : {}),
          });
          if (interrupted()) { index += 1; continue; }
          observation = trackFullObservation(await deps.observe(opened.targetId));
          if (observation.grant.targetId) {
            deps.onCursor?.({
              kind: "show",
              grantId: observation.grant.grantId,
              bounds: observation.grant.bounds,
            });
          }
          repeatedRefusals = 0;
          lastRefusal = undefined;
        } catch (error) {
          const code = errorCode(error);
          record({
            index,
            action: answer.kind,
            ok: false,
            errorCode: code,
            target: targetText,
            ...(answer.note ? { note: answer.note } : {}),
          });
          const terminal = TERMINAL_CODES[code];
          if (terminal && GRANT_LEVEL_OUTCOMES.has(terminal)) {
            return {
              outcome: terminal,
              summary: summarize(terminal, steps, undefined, code),
              steps,
              errorCode: code,
            };
          }
          repeatedRefusals = code === lastRefusal ? repeatedRefusals + 1 : 1;
          lastRefusal = code;
          if (repeatedRefusals >= MAX_REPEATED_REFUSALS) {
            return {
              outcome: "failed",
              summary: summarize("failed", steps, undefined, code),
              steps,
              errorCode: code,
            };
          }
        }
        index += 1;
        continue;
      }

      if (answer.kind === "switch") {
        activeZoomRect = undefined;
        const label = windowLabel(observation, answer.window) ?? `window ${answer.window}`;
        try {
          observation = trackFullObservation(await deps.observe(answer.window));
          record({
            index,
            action: "switch",
            ok: true,
            target: label,
            ...(answer.note ? { note: answer.note } : {}),
          });
          // The overlay frames the window being worked on, so it moves too.
          if (observation.grant.targetId) {
            deps.onCursor?.({
              kind: "show",
              grantId: observation.grant.grantId,
              bounds: observation.grant.bounds,
            });
          }
          repeatedRefusals = 0;
          lastRefusal = undefined;
        } catch (error) {
          const code = errorCode(error);
          record({
            index,
            action: "switch",
            ok: false,
            errorCode: code,
            target: label,
            ...(answer.note ? { note: answer.note } : {}),
          });
          const terminal = TERMINAL_CODES[code];
          if (terminal && GRANT_LEVEL_OUTCOMES.has(terminal)) {
            return {
              outcome: terminal,
              summary: summarize(terminal, steps, undefined, code),
              steps,
              errorCode: code,
            };
          }
          // A window the host refuses is not the end of the task: the model is
          // told, and may do something else with its remaining steps.
          repeatedRefusals = code === lastRefusal ? repeatedRefusals + 1 : 1;
          lastRefusal = code;
          if (repeatedRefusals >= MAX_REPEATED_REFUSALS) {
            return {
              outcome: "failed",
              summary: summarize("failed", steps, undefined, code),
              steps,
              errorCode: code,
            };
          }
        }
        index += 1;
        continue;
      }

      if (!observation.grant.targetId) {
        const firstActionKind =
          answer.kind === "batch" ? answer.actions[0].kind : answer.action.kind;
        const reason = "no window is bound yet; call open_app, open_url, or switch first";
        record({
          index,
          action: firstActionKind,
          ok: false,
          errorCode: "COMPUTER_ACTION_REJECTED",
          target: reason,
          ...(answer.note ? { note: answer.note } : {}),
        });
        repeatedRefusals = reason === lastRefusal ? repeatedRefusals + 1 : 1;
        lastRefusal = reason;
        if (repeatedRefusals >= MAX_REPEATED_REFUSALS) {
          return {
            outcome: "failed",
            summary: summarize("failed", steps, undefined, "COMPUTER_ACTION_REJECTED"),
            steps,
            errorCode: "COMPUTER_ACTION_REJECTED",
          };
        }
        index += 1;
        continue;
      }

      // A single action and a batch share the same refusal, settling and retry guards.
      const actions = answer.kind === "batch" ? answer.actions : [answer.action];
      const expectedRevision = observation.inspection.revision;
      const batchDelay = deps.batchStepDelayMs ?? DEFAULT_BATCH_STEP_DELAY_MS;
      const wait = deps.wait ?? defaultWait;
      let lastSucceededStep: ComputerStepRecord | undefined;
      let finishedPlan = false;
      for (let b = 0; b < actions.length && index < maxSteps; b += 1) {
        if (interrupted()) break;
        const outcome = await dispatchSingleAction(actions[b], b === 0 ? answer.note : undefined);
        if (outcome.kind === "interrupted") break;
        index += 1;
        if (outcome.kind !== "ok") {
          const reason = outcome.kind === "invalid" ? outcome.reason : outcome.code;
          const code = outcome.kind === "invalid" ? "COMPUTER_ACTION_REJECTED" : outcome.code;
          const terminal = outcome.kind === "refused" ? outcome.terminal : undefined;
          repeatedRefusals = reason === lastRefusal ? repeatedRefusals + 1 : 1;
          lastRefusal = reason;
          if (terminal || repeatedRefusals >= MAX_REPEATED_REFUSALS) {
            const result = terminal ?? "failed";
            return { outcome: result, summary: summarize(result, steps, undefined, code), steps, errorCode: code };
          }
          break;
        }
        lastSucceededStep = outcome.step;
        if (outcome.actResult.revision !== expectedRevision || outcome.actResult.grantId !== observation.grant.grantId) break;
        finishedPlan = b + 1 === actions.length;
        if (b + 1 < actions.length && index < maxSteps && batchDelay > 0) await wait(batchDelay);
      }
      activeZoomRect = undefined;
      if (index >= maxSteps) break;
      if (interrupted()) continue;
      const before = observation;
      observation = await feedback.afterInput(deps.observe, wait, lastSucceededStep);
      if (!finishedPlan || interrupted()) continue;
      if (local?.findText) {
        pending = { answer: continueFind(local.findText, before, observation) };
      } else if (answer.reviewAfter && allowReview && matchesFrame(observation, before)) {
        // Skip only the planner's completion proposal, never the independent check.
        pending = { answer: { kind: "done", summary: "" } };
      }
    }

    return { outcome: "step-limit", summary: summarize("step-limit", steps), steps };
  } catch (error) {
    const code = errorCode(error);
    const outcome = TERMINAL_CODES[code] ?? "failed";
    const hasComputerCode =
      error !== null &&
      typeof error === "object" &&
      "code" in error &&
      typeof (error as { code?: unknown }).code === "string" &&
      (error as { code: string }).code.startsWith("COMPUTER_");
    const detail =
      !hasComputerCode && error instanceof Error && error.message.trim()
        ? error.message.trim().slice(0, 240)
        : undefined;
    const baseSummary = summarize(outcome, steps, undefined, code);
    return {
      outcome,
      summary: detail ? `${baseSummary} Detail: ${detail}` : baseSummary,
      steps,
      errorCode: code,
    };
  } finally {
    if (observation.grant.grantId) {
      deps.onCursor?.({ kind: "hide", grantId: observation.grant.grantId });
    }
  }
}
