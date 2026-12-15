/**
 * Per-workspace / per-group async FIFO write mutex.
 *
 * Ensures AI employees with mutating tools (`Edit`, `Write`, `Bash`) execute
 * serially without stepping on each other's file edits, while read-only
 * employees remain free to run concurrently.
 */
export class GroupWriteLock {
  private readonly queues = new Map<
    string,
    Array<{
      ownerId: string;
      resolve: (release: () => void) => void;
      reject: (err: Error) => void;
      cleanup?: () => void;
    }>
  >();

  private readonly activeOwners = new Map<string, string>();

  ownerOf(key: string): string | undefined {
    return this.activeOwners.get(key);
  }

  acquire(key: string, ownerId: string, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(Object.assign(new Error("Write lock aborted"), { name: "AbortError" }));
    }

    if (!this.activeOwners.has(key)) {
      this.activeOwners.set(key, ownerId);
      return Promise.resolve(this.makeRelease(key, ownerId));
    }

    return new Promise<() => void>((resolve, reject) => {
      const queue = this.queues.get(key) ?? [];
      const waiter: {
        ownerId: string;
        resolve: (release: () => void) => void;
        reject: (err: Error) => void;
        cleanup?: () => void;
      } = { ownerId, resolve, reject };

      if (signal) {
        const onAbort = () => {
          const list = this.queues.get(key);
          if (list) {
            const idx = list.indexOf(waiter);
            if (idx >= 0) list.splice(idx, 1);
            if (list.length === 0) this.queues.delete(key);
          }
          reject(Object.assign(new Error("Write lock aborted"), { name: "AbortError" }));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        waiter.cleanup = () => signal.removeEventListener("abort", onAbort);
      }

      queue.push(waiter);
      this.queues.set(key, queue);
    });
  }

  private makeRelease(key: string, ownerId: string): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (this.activeOwners.get(key) !== ownerId) return;

      const queue = this.queues.get(key);
      while (queue && queue.length > 0) {
        const next = queue.shift()!;
        next.cleanup?.();
        if (queue.length === 0) this.queues.delete(key);
        this.activeOwners.set(key, next.ownerId);
        next.resolve(this.makeRelease(key, next.ownerId));
        return;
      }

      this.activeOwners.delete(key);
    };
  }
}
