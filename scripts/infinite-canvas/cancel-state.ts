import type { CanvasNodeData, CanvasNodeMetadata } from "@infinite-canvas/shared/canvas/schema/canvas";

// A rerun replaces the visible image slots before the first result arrives.
export const previousImages = new WeakMap<AbortController, CanvasNodeMetadata>();

export function cancelledMedia(node: CanvasNodeData, previous?: CanvasNodeMetadata): CanvasNodeData {
  const metadata: CanvasNodeMetadata = {
    ...node.metadata, status: "idle", staraiCancelled: true, errorDetails: undefined,
  };
  if (node.type === "image") {
    const completed = metadata.images?.filter(image => image.status === "success") ?? [];
    const prior = previous?.images?.filter(image => image.status === "success") ?? [];
    // A retry keeps sibling IDs. Reuse the old slot order and never duplicate
    // successful siblings. A fresh batch has distinct IDs and comes first.
    const priorIds = new Set(prior.map(image => image.id));
    const images = [...completed.filter(image => !priorIds.has(image.id)), ...prior];
    metadata.images = images.length ? images : undefined;
    const primary = metadata.primaryImageId ?? previous?.primaryImageId;
    metadata.primaryImageId = images.find(image => image.id === primary)?.id ?? images[0]?.id;
  }
  return { ...node, metadata };
}

// Hold the entire batch on the editor side. Removing the controls and
// releasing the requests happen together, before any billable IPC can start.
const windows = new WeakMap<object, Promise<void>>();
const seconds = new Map<string, number>();
const listeners = new Set<() => void>();

export function subscribeWithdrawal(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function withdrawalSeconds(nodeId: string) {
  return seconds.get(nodeId) ?? 0;
}

export function beforeSubmission(run: { nodeId: string }, owner: AbortSignal) {
  const existing = windows.get(run);
  if (existing) return existing;
  owner.throwIfAborted();
  const waiting = new Promise<void>((resolve, reject) => {
    const deadline = performance.now() + 5_000;
    let timer: ReturnType<typeof setTimeout>;
    function refresh() {
      const left = deadline - performance.now();
      clearTimeout(timer);
      if (owner.aborted || left <= 0) {
        owner.removeEventListener("abort", refresh);
        seconds.delete(run.nodeId);
        if (owner.aborted) reject(owner.reason);
        else resolve();
      } else {
        const value = Math.ceil(left / 1_000);
        seconds.set(run.nodeId, value);
        timer = setTimeout(refresh, Math.ceil(left - (value - 1) * 1_000));
      }
      listeners.forEach(listener => listener());
    }
    owner.addEventListener("abort", refresh, { once: true });
    refresh();
  });
  windows.set(run, waiting);
  return waiting;
}
