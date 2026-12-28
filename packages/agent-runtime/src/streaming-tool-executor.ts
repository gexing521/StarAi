import {
  createAssistantMessageEventStream,
  type AssistantMessageEventStream,
  type ToolCall,
} from "@earendil-works/pi-ai";

/**
 * Pure read-only local core tools eligible for speculative background execution
 * while the model is still streaming subsequent tool calls or prose.
 */
export const SPECULATIVE_READ_TOOLS: ReadonlySet<string> = new Set([
  "Read",
  "Glob",
  "Grep",
]);

export const MAX_SPECULATIVE_IN_FLIGHT = 6;

export function stableToolArgsKey(args: unknown): string {
  if (args === null || typeof args !== "object") return JSON.stringify(args);
  if (Array.isArray(args)) {
    return `[${args.map(stableToolArgsKey).join(",")}]`;
  }
  const entries = Object.entries(args as Record<string, unknown>)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableToolArgsKey(v)}`).join(",")}}`;
}

type SpeculativeEntry<T> = {
  toolName: string;
  argsKey: string;
  abortController: AbortController;
  onDiscard?: () => void;
  promise: Promise<{ ok: true; value: T } | { ok: false; error: unknown }>;
};

export type StreamingToolWrapOptions<T> = {
  /** Normalize raw tool call arguments before matching and execution. */
  normalizeArgs: (toolName: string, rawArgs: unknown) => unknown;
  /** Return false to suppress speculative launch (e.g. remote, steered, or disallowed). */
  canSpeculate: (toolCall: ToolCall, normalizedArgs: unknown) => boolean;
  /** Execute the read-only host tool call in the background. */
  execute: (
    toolCall: ToolCall,
    normalizedArgs: unknown,
    signal: AbortSignal,
  ) => Promise<T>;
  /** Optional cleanup fired ONLY when an unconsumed speculative call is discarded/aborted. */
  onDiscard?: (toolCall: ToolCall) => void;
};

/**
 * Speculative Streaming Tool Executor (Claude Code `StreamingToolExecutor`
 * pattern): as soon as a pure read-only tool call (`Read`/`Glob`/`Grep`)
 * finishes streaming (`toolcall_end`), launch its Host RPC immediately while
 * the model continues streaming remaining tool calls or prose.
 *
 * Ordering guarantees:
 * - As soon as any non-read tool call (`Write`/`Edit`/`Bash`/`Task`/etc.)
 *   appears in the assistant message, speculation stops for all subsequent
 *   calls in that message so read-after-write ordering is strictly preserved.
 * - If the stream ends with `error`, `aborted`, or `length` (truncated tool
 *   calls), every speculative call is immediately aborted and discarded.
 * - If a speculative call is never consumed (e.g. blocked by `beforeToolCall`
 *   or steering), `discardAll()` cleans it up cleanly.
 */
export class StreamingToolExecutor<T = unknown> {
  private readonly entries = new Map<string, SpeculativeEntry<T>>();

  wrapStream(
    inner: AssistantMessageEventStream,
    opts: StreamingToolWrapOptions<T>,
  ): AssistantMessageEventStream {
    const outer = createAssistantMessageEventStream();
    const streamEntryIds: string[] = [];
    let canSpeculate = true;

    const abortStreamEntries = () => {
      for (const id of streamEntryIds.splice(0)) {
        const entry = this.entries.get(id);
        if (!entry) continue;
        this.entries.delete(id);
        entry.abortController.abort();
        entry.onDiscard?.();
      }
    };

    void (async () => {
      try {
        for await (const event of inner) {
          if (event.type === "toolcall_end") {
            const tc = event.toolCall;
            if (!SPECULATIVE_READ_TOOLS.has(tc.name)) {
              // Any mutating / shell / delegation call closes the speculative
              // read prefix for the rest of this assistant message.
              canSpeculate = false;
            } else if (
              canSpeculate &&
              this.entries.size < MAX_SPECULATIVE_IN_FLIGHT &&
              !this.entries.has(tc.id)
            ) {
              try {
                const normalized = opts.normalizeArgs(tc.name, tc.arguments);
                if (opts.canSpeculate(tc, normalized)) {
                  const argsKey = stableToolArgsKey(normalized);
                  const abortController = new AbortController();
                  const promise = opts
                    .execute(tc, normalized, abortController.signal)
                    .then(
                      (value): { ok: true; value: T } => ({ ok: true, value }),
                      (error: unknown): { ok: false; error: unknown } => ({
                        ok: false,
                        error,
                      }),
                    );
                  // Prevent unhandled rejections if discarded before consumption.
                  void promise.catch(() => {});
                  this.entries.set(tc.id, {
                    toolName: tc.name,
                    argsKey,
                    abortController,
                    ...(opts.onDiscard ? { onDiscard: () => opts.onDiscard?.(tc) } : {}),
                    promise,
                  });
                  streamEntryIds.push(tc.id);
                }
              } catch {
                // Invalid arguments fall through to the normal validation path.
              }
            }
          } else if (
            event.type === "error" ||
            (event.type === "done" &&
              (event.reason === "length" ||
                event.message.stopReason === "length" ||
                event.message.stopReason === "error" ||
                event.message.stopReason === "aborted"))
          ) {
            abortStreamEntries();
          }
          outer.push(event);
        }
        const finalMessage = await inner.result();
        if (
          finalMessage.stopReason === "error" ||
          finalMessage.stopReason === "aborted" ||
          finalMessage.stopReason === "length"
        ) {
          abortStreamEntries();
        }
        outer.end(finalMessage);
      } catch (error) {
        abortStreamEntries();
        throw error;
      }
    })().catch(() => {
      abortStreamEntries();
    });

    return outer;
  }

  /**
   * Consume a pre-started speculative result when `pi-agent-core` reaches the
   * matching tool execution step. Returns `undefined` on cache miss or
   * argument mismatch (falling back transparently to normal execution).
   */
  consume(
    toolCallId: string,
    toolName: string,
    normalizedArgs: unknown,
    callerSignal?: AbortSignal,
  ): Promise<T> | undefined {
    const entry = this.entries.get(toolCallId);
    if (!entry) return undefined;
    this.entries.delete(toolCallId);
    if (
      entry.toolName !== toolName ||
      entry.argsKey !== stableToolArgsKey(normalizedArgs)
    ) {
      entry.abortController.abort();
      entry.onDiscard?.();
      return undefined;
    }
    if (callerSignal) {
      if (callerSignal.aborted) {
        entry.abortController.abort();
      } else {
        const forwardAbort = () => entry.abortController.abort();
        callerSignal.addEventListener("abort", forwardAbort, { once: true });
        void entry.promise.finally(() => {
          callerSignal.removeEventListener("abort", forwardAbort);
        });
      }
    }
    return entry.promise.then((settled) => {
      if (settled.ok) return settled.value;
      throw settled.error;
    });
  }

  /** Abort and discard every unconsumed speculative call. */
  discardAll(): void {
    for (const [id, entry] of this.entries.entries()) {
      this.entries.delete(id);
      entry.abortController.abort();
      entry.onDiscard?.();
    }
  }

  get size(): number {
    return this.entries.size;
  }
}
