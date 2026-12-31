import { beforeSubmission } from "./cancel-state";

// Never persist desktop receipts in node metadata or pass them to user channels.
type Run = { id: string; nodeId: string; kind: string; slots: string[] };
type Request = { owner: AbortSignal; run?: Run; stop: () => Promise<void> };
const owners = new WeakMap<AbortSignal, Request>();
const requests = new WeakMap<AbortSignal, Request & { slot: string }>();
export const receipts = new WeakMap<object, Run[]>();

export function bindDesktopRun(scope: { signal: AbortSignal; desktopRun?: Run }, owner: AbortSignal, stop: () => Promise<void>) {
  owners.set(owner, { owner, run: scope.desktopRun, stop });
}

export function bindDesktopSlot(owner: AbortSignal, signal: AbortSignal, slot = "") {
  const request = owners.get(owner);
  if (!request) return;
  if (slot) request.run?.slots.push(slot);
  requests.set(signal, { ...request, slot });
}

export function desktopRequest(signal: AbortSignal) {
  const request = requests.get(signal);
  if (!request) return;
  const { run, slot, stop, owner } = request;
  return {
    key: run && { id: run.id, nodeId: run.nodeId, slot }, stop,
    wait: () => run && beforeSubmission(run, owner),
  };
}
