import type { SimpleStreamOptions } from "@earendil-works/pi-ai";
import { supportsPersistentReasoning } from "@pi-desktop/shared";

type Item = Record<string, unknown>;
function item(value: unknown): value is Item {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function key(value: Item): string | undefined {
  if (value.type === "function_call" || value.type === "custom_tool_call") return `call:${value.call_id}`;
  return typeof value.id === "string" ? `id:${value.id}` : undefined;
}

/** Stateless Responses needs the original, ordered output (including hosted clock
 * items that Pi does not render). Keep only this foreground turn, never tool results. */
export class PersistentTurn {
  private readonly batches = new Map<string, Item[]>();
  private deadline?: Item;
  private cutoff = Date.now() + 24 * 60 * 60 * 1000;

  private remember(output: Item[]) {
    for (const entry of output) {
      if (entry.type === "reasoning_deadline" && typeof entry.deadline === "string") {
        const time = Date.parse(entry.deadline);
        if (Number.isFinite(time) && (!this.deadline || time < this.cutoff)) {
          this.deadline = entry;
          this.cutoff = Math.min(this.cutoff, time);
        }
      }
      const id = key(entry);
      if (id) this.batches.set(id, output);
    }
  }

  private replay(input: unknown[]): unknown[] {
    const seen = new Set<Item[]>();
    const result: unknown[] = [];
    for (const entry of input) {
      if (item(entry) && entry.type === "configuration_update" && entry.reasoning) continue;
      const id = item(entry) ? key(entry) : undefined;
      const batch = id ? this.batches.get(id) : undefined;
      if (!batch) result.push(entry);
      else if (!seen.has(batch)) {
        result.push(...batch);
        seen.add(batch);
      }
    }
    // A compacted transcript may no longer contain the first tool call.
    if (this.deadline && !result.some((value) => item(value) && value.type === "reasoning_deadline")) {
      result.unshift(this.deadline);
    }
    return result;
  }

  options(base: SimpleStreamOptions): SimpleStreamOptions {
    const completed = new Map<number, Item>();
    return {
      ...base,
      reasoning: undefined,
      serviceTier: undefined,
      onPayload: async (payload, model) => {
        const next = await base.onPayload?.(payload, model);
        const body = next === undefined ? payload : next;
        if (model.api !== "openai-responses" || !item(body) || !Array.isArray(body.input) ||
            !supportsPersistentReasoning({ apiStyle: model.api }, model.id) || body.model !== model.id) {
          throw new Error("Persistent reasoning requires GPT-6.3 Astra on Responses.");
        }
        if (Date.now() >= this.cutoff) throw new Error("reasoning_deadline_exceeded");
        completed.clear();
        const tools: unknown[] = Array.isArray(body.tools) ? body.tools : [];
        const include: unknown[] = Array.isArray(body.include) ? body.include : [];
        const request = { ...body };
        delete request.service_tier;
        delete request.reasoning_effort;
        return {
          ...request,
          store: false,
          input: this.replay(body.input),
          tools: [...tools.filter((tool) => !item(tool) || tool.type !== "clock"), { type: "clock" }],
          include: [...new Set([...include, "reasoning.encrypted_content"])],
          reasoning: { experimental: { persistent: { deadline: "24h" } } },
        };
      },
      onProviderStreamEvent: async (event, model) => {
        await base.onProviderStreamEvent?.(event, model);
        if (!item(event)) return;
        if (event.type === "response.output_item.done" && item(event.item)) {
          completed.set(typeof event.output_index === "number" ? event.output_index : completed.size, event.item);
        }
        if (event.type !== "response.completed" || !item(event.response)) return;
        const output = event.response.output;
        this.remember(Array.isArray(output) && output.length ? output.filter(item) :
          [...completed.entries()].sort(([a], [b]) => a - b).map(([, value]) => value));
      },
    };
  }
}
