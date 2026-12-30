import { setTimeout as delay } from "node:timers/promises";

type Fields = Record<string, unknown>;
type Run = {
  nodeId: string;
  kind: string;
  slots: Set<string>;
  submitAfter: number;
  current: () => void;
};
function record(value: unknown): value is Fields {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function cancelled(): never {
  throw new DOMException("Canvas generation cancelled", "AbortError");
}

/** Private receipts from the bound editor. A guest flag alone cannot authorize a charge. */
export class CanvasGenerations {
  private readonly runs = new Map<string, Run>();
  private readonly pending = new Set<Promise<void>>();

  async dispatch(name: string, args: Fields, projectId: string, current: () => void, invoke: () => Promise<unknown>) {
    const flow = name === "canvas_create_generation_flow" && args.autoRun === true;
    const operations = name === "canvas_apply_ops" && Array.isArray(args.ops)
      ? args.ops.filter(record).filter(op => op.type === "run_generation") : [];
    if (!flow && !operations.length) return invoke();

    // A model request can arrive over IPC before the CLI has returned its MCP response.
    const ready = Promise.withResolvers<void>();
    this.pending.add(ready.promise);
    try {
      const result = await invoke();
      current();
      if (!record(result) || !Array.isArray(result.content)) return result;
      const block = result.content[0];
      if (!record(block) || typeof block.text !== "string") return result;
      let data: unknown;
      try { data = JSON.parse(block.text); } catch { return result; }
      if (!record(data) || !Array.isArray(data.desktopRuns)) return result;
      const { desktopRuns, ...summary } = data;
      // Keep run IDs out of the model context and persisted tool results.
      block.text = JSON.stringify(summary);
      const nodes = summary.submittedNodeIds;
      if (summary.projectId !== projectId || !Array.isArray(nodes) || nodes.length !== (flow ? 1 : operations.length)) return result;
      for (const [index, receipt] of desktopRuns.entries()) {
        if (!record(receipt)) continue;
        const { id, nodeId, kind, slots } = receipt;
        const expected = flow ? args.mode ?? "image" : operations[index]?.mode;
        if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id) || this.runs.has(id) ||
          typeof nodeId !== "string" || nodeId !== nodes[index] || (!flow && nodeId !== operations[index]?.nodeId) ||
          typeof kind !== "string" || !["text", "image", "video", "audio"].includes(kind) || (expected && kind !== expected) ||
          !Array.isArray(slots) || !slots.length || slots.length > (kind === "image" || kind === "text" ? 15 : 1) ||
          !slots.every(slot => typeof slot === "string") || (flow && args.count != null && slots.length > Number(args.count))) continue;
        // The editor holds all slots until the countdown closes. Enforce the
        // same minimum in main without adding a second five-second wait.
        this.runs.set(id, { kind, nodeId, slots: new Set(slots), current, submitAfter: Date.now() + 5_000 });
      }
      return result;
    } finally {
      this.pending.delete(ready.promise);
      ready.resolve();
    }
  }

  private async lookup(id: string) {
    if (!this.runs.has(id) && this.pending.size) await Promise.all(this.pending);
    return this.runs.get(id);
  }

  async claim(payload: Fields, signal: AbortSignal) {
    const key = payload.desktopRun;
    if (!record(key) || typeof key.id !== "string" || typeof key.slot !== "string") cancelled();
    const { id } = key;
    const run = await this.lookup(id);
    signal.throwIfAborted();
    if (!run || run.kind !== payload.kind || run.nodeId !== key.nodeId ||
      (payload.count ?? 1) !== 1 || !run.slots.delete(key.slot)) cancelled();
    const current = () => {
      signal.throwIfAborted();
      if (this.runs.get(id) !== run) cancelled();
      try { run.current(); } catch { cancelled(); }
    };
    current();
    return async () => {
      const remaining = run.submitAfter - Date.now();
      if ((run.kind === "image" || run.kind === "video") && remaining > 0) await delay(remaining, undefined, { signal });
      current();
      return true;
    };
  }

  async settled(id: string) {
    const run = await this.lookup(id);
    if (run && this.runs.delete(id) && ![...this.runs.values()].some(item => item.nodeId === run.nodeId)) return run.nodeId;
  }
}
