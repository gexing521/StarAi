/**
 * Bound an updater wait without cancelling the underlying work. A hung feed
 * must not pin the desktop's update state indefinitely.
 */

export const UPDATE_CHECK_TIMEOUT_CODE = "UPDATE_CHECK_TIMEOUT";

export function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
  signal?: AbortSignal,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel: (() => void) | undefined;
  const timeout = new Promise<T>((_, reject) => {
    if (signal) {
      cancel = () => reject(signal.reason);
      if (signal.aborted) return cancel();
      signal.addEventListener("abort", cancel, { once: true });
    }
    timer = setTimeout(() => {
      reject(
        Object.assign(new Error(`${label} timed out`), {
          code: UPDATE_CHECK_TIMEOUT_CODE,
        }),
      );
    }, timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
    if (cancel) signal?.removeEventListener("abort", cancel);
  });
}
