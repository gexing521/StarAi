export const CANVAS_POLL_MS = { image: 20_000, video: 60_000 } as const;

type Fields = Record<string, unknown>;
type Pending = { source: string; id: string; due: number };

function record(value: unknown): value is Fields {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function rows(value: unknown): Fields[] {
  return Array.isArray(value) ? value.filter(record) : [];
}

function decode(result: unknown) {
  if (!record(result)) return;
  const text = rows(result.content).find(item => item.type === "text")?.text;
  if (typeof text !== "string") return result;
  try {
    const data: unknown = JSON.parse(text);
    return record(data) ? data : undefined;
  } catch {
    // Scheduling must never replace the original tool result.
    return;
  }
}

// Mirror the bundled generation_get_status filters. A workbench task ID and
// a canvas node ID are different namespaces, even if the strings match.
function matches(args: Fields, { source, id }: Pending) {
  const nodes = Array.isArray(args.nodeIds) ? args.nodeIds : [];
  if (args.scope && args.scope !== "all" && args.scope !== source) return false;
  if (source === "canvas") return nodes.length ? nodes.includes(id) : !args.taskId;
  return args.taskId ? id === args.taskId : !nodes.length;
}

/** Owned by one admitted turn. Delay a status call before starting its MCP timeout. */
export class CanvasPolling {
  private readonly pending = new Map<string, Pending>();
  private readonly waiters = new Set<() => void>();
  private readonly checks = new Map<string, Promise<unknown>>();

  // One read for parallel calls with the same filters. Other canvas tools
  // and status reads for unrelated nodes can run while this one is waiting.
  check(args: Fields, signal: AbortSignal, invoke: () => Promise<unknown>) {
    const ids = Array.isArray(args.nodeIds) ? [...args.nodeIds].sort() : [];
    const key = JSON.stringify([args.scope, args.taskId, ids, args.limit]);
    const existing = this.checks.get(key);
    if (existing) return existing;
    const request = this.before(args, signal).then(invoke).then(result => {
      this.observe("generation_get_status", args, result);
      return result;
    }).finally(() => this.checks.delete(key));
    this.checks.set(key, request);
    return request;
  }

  async before(args: Fields, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const jobs = [...this.pending.values()].filter(item => matches(args, item));
    if (!jobs.length) return;
    // Capture this call's deadlines once. A completion can shorten the
    // wait, but another status response cannot add a second interval.
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const finish = () => {
        clearTimeout(timer);
        this.waiters.delete(schedule);
        signal.removeEventListener("abort", finish);
        if (signal.aborted) reject(signal.reason);
        else resolve();
      };
      const schedule = () => {
        clearTimeout(timer);
        let due = 0;
        for (const job of jobs) {
          if (this.pending.has(`${job.source}:${job.id}`)) due = Math.max(due, job.due);
        }
        const remaining = due - Date.now();
        if (remaining <= 0) finish();
        else timer = setTimeout(finish, remaining);
      };
      this.waiters.add(schedule);
      signal.addEventListener("abort", finish, { once: true });
      schedule();
    });
  }

  completed(nodeId: string) {
    this.forget("canvas", nodeId);
  }

  private forget(source: string, id: string) {
    if (this.pending.delete(`${source}:${id}`)) this.waiters.forEach(wake => wake());
  }

  private track(id: string, kind: unknown, source = "canvas") {
    const interval = kind === "video" || kind === "image" ? CANVAS_POLL_MS[kind] : 0;
    if (interval) this.pending.set(`${source}:${id}`, { id, source, due: Date.now() + interval });
  }

  observe(name: string, args: Fields, result: unknown): void {
    if (name !== "generation_get_status" && name !== "canvas_create_generation_flow" && name !== "canvas_apply_ops") return;
    const data = decode(result);
    if (!data) return;
    if (name === "generation_get_status") {
      for (const { id, kind, source, status } of rows(data.tasks)) {
        if (typeof id !== "string") continue;
        const origin = source === "image" || source === "video" ? source : "canvas";
        if (status === "running" || status === "queued") this.track(id, kind ?? origin, origin);
        else this.forget(origin, id);
      }
      return;
    }
    if (Array.isArray(data.deletedNodeIds)) {
      for (const id of data.deletedNodeIds) if (typeof id === "string") this.completed(id);
    }
    if (!Array.isArray(data.submittedNodeIds)) return;
    const modes = new Map(rows(data.nodes).map(node => [node.id, node.type]));
    for (const op of rows(args.ops)) {
      if (op.type === "run_generation" && op.mode) modes.set(op.nodeId, op.mode);
    }
    for (const id of data.submittedNodeIds) {
      if (typeof id !== "string") continue;
      const mode = name === "canvas_create_generation_flow" ? args.mode ?? "image" : modes.get(id);
      this.track(id, mode);
    }
  }
}
