import type { ComputerAction, ComputerStepRecord } from "@pi-desktop/shared";
import { computeFrameDiff, FRAME_DIFF_STALE_THRESHOLD } from "./diff.js";
import type { Observation } from "./prompt.js";

type Point = { x: number; y: number };
type Click = { uid?: string; point?: Point };
const SETTLE_MS = 220;
const MAX_STALLED_TARGETS = 8;

function sameTarget(a: Click, b: Click): boolean {
  if (a.uid && a.uid === b.uid) return true;
  return !!a.point && !!b.point && Math.abs(a.point.x - b.point.x) <= 2 && Math.abs(a.point.y - b.point.y) <= 2;
}

function clickTarget(action: ComputerAction, point?: Point): Click | undefined {
  // Treat a double/triple click on the same spot as a repeat, not a recovery.
  if (!["click", "double_click", "triple_click", "right_click"].includes(action.kind)) return undefined;
  return { uid: action.uid, point };
}

function scopeKey({ grant, inspection }: Observation): string {
  return JSON.stringify([grant.grantId, grant.targetId, inspection.revision]);
}

/** Per-call state. No screenshots, text values or model replies are retained. */
export class VisualFeedback {
  private scope?: string;
  private signature?: Uint8Array;
  private staleStreak = 0;
  private readonly stalled: Click[] = [];
  private readonly pending: Click[] = [];

  private change(frame: Observation): number | undefined {
    if (frame.zoomRect || !frame.grant.targetId || this.scope !== scopeKey(frame)
      || !this.signature || !frame.frameSignature) return undefined;
    return computeFrameDiff(this.signature, frame.frameSignature);
  }

  isRepeat(frame: Observation, action: ComputerAction, point?: Point): boolean {
    const click = clickTarget(action, point);
    if (!click || this.scope !== scopeKey(frame)) return false;
    return this.stalled.some((target) => sameTarget(target, click))
      || this.pending.some((target) => sameTarget(target, click));
  }

  dispatched(frame: Observation, action: ComputerAction, point?: Point): void {
    const click = clickTarget(action, point);
    if (click && frame.capture && this.signature && this.scope === scopeKey(frame)) this.pending.push(click);
  }

  track(frame: Observation, step?: ComputerStepRecord): Observation {
    if (frame.zoomRect) return frame;
    const ratio = this.change(frame);
    if (ratio === undefined || ratio >= FRAME_DIFF_STALE_THRESHOLD) {
      this.stalled.length = 0;
      this.staleStreak = 0;
    } else if (step) {
      this.staleStreak += 1;
      this.stalled.push(...this.pending);
      if (this.stalled.length > MAX_STALLED_TARGETS) this.stalled.splice(0, this.stalled.length - MAX_STALLED_TARGETS);
    }
    this.pending.length = 0;
    this.scope = scopeKey(frame);
    this.signature = frame.frameSignature;
    if (step && ratio !== undefined) {
      step.visualChange = ratio;
      return { ...frame, visualDiff: { changedRatio: ratio, staleStreak: this.staleStreak } };
    }
    return frame;
  }

  /** Give a slow transition one bounded local read, never a background capture loop. */
  async afterInput(
    observe: () => Promise<Observation>,
    wait: (ms: number) => Promise<void>,
    step?: ComputerStepRecord,
  ): Promise<Observation> {
    let frame = await observe();
    const ratio = this.change(frame);
    if (step && this.pending.length && ratio !== undefined && ratio < FRAME_DIFF_STALE_THRESHOLD
      && frame.capture && frame.grant.capture === "a11y-and-pixels" && !frame.inspection.secureInput) {
      await wait(SETTLE_MS);
      frame = await observe();
    }
    return this.track(frame, step);
  }
}
