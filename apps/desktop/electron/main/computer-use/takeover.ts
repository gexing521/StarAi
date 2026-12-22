/**
 * Human takeover ("Take the wheel") gate for Computer Use.
 *
 * When paused, every agent observation/action waits cleanly without injecting
 * mouse or keyboard input while the user finishes a login, 2FA, or manual step.
 * Resuming wakes the loop so it captures a fresh observation before continuing.
 */
export type ComputerTakeoverController = {
  isPaused: () => boolean;
  generation: () => number;
  setPaused: (paused: boolean) => boolean;
  reset: () => void;
  waitIfPaused: (signal: AbortSignal) => Promise<void>;
  subscribe: (listener: (paused: boolean) => void) => () => void;
};

export function createComputerTakeoverController(): ComputerTakeoverController {
  let paused = false;
  let generation = 0;
  const waiters = new Set<() => void>();
  const listeners = new Set<(paused: boolean) => void>();

  const notify = () => {
    for (const listener of listeners) {
      try {
        listener(paused);
      } catch {
        // Listener errors must never block resume.
      }
    }
  };

  const wakeAll = () => {
    for (const wake of waiters) wake();
    waiters.clear();
  };

  const setPaused = (next: boolean): boolean => {
    const normalized = Boolean(next);
    if (paused === normalized) return paused;
    paused = normalized;
    // A pause/resume pair may occur entirely within one model request.
    if (paused) generation += 1;
    if (!paused) wakeAll();
    notify();
    return paused;
  };

  const reset = () => {
    if (!paused && waiters.size === 0) return;
    paused = false;
    wakeAll();
    notify();
  };

  const waitIfPaused = (signal: AbortSignal): Promise<void> => {
    if (signal.aborted) {
      return Promise.reject(Object.assign(new Error("aborted"), { code: "TURN_ABORTED" }));
    }
    if (!paused) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        waiters.delete(onResume);
        signal.removeEventListener("abort", onAbort);
      };
      const onResume = () => {
        cleanup();
        if (signal.aborted) {
          reject(Object.assign(new Error("aborted"), { code: "TURN_ABORTED" }));
        } else {
          resolve();
        }
      };
      const onAbort = () => {
        cleanup();
        reject(Object.assign(new Error("aborted"), { code: "TURN_ABORTED" }));
      };
      waiters.add(onResume);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  };

  const subscribe = (listener: (state: boolean) => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    isPaused: () => paused,
    generation: () => generation,
    setPaused,
    reset,
    waitIfPaused,
    subscribe,
  };
}

export const defaultComputerTakeover = createComputerTakeoverController();
