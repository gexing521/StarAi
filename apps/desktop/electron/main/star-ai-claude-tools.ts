import { createHash } from "node:crypto";

type JsonObject = Record<string, unknown>;
const object = (value: unknown): JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};

// These native names are accepted by the Claude group. Desktop extensions use
// the MCP namespace on the wire, while their executors retain the local names.
const nativeTools = new Set([
  "Bash", "Read", "Edit", "Write", "Glob", "Grep", "Skill", "EnterPlanMode",
  "Task", "TaskList", "TaskStop", "ToolSearch",
]);

function renameFunction(value: unknown, names: ReadonlyMap<string, string>): unknown {
  const call = object(value);
  const fn = object(call.function);
  const name = typeof fn.name === "string" ? names.get(fn.name) : undefined;
  return name ? { ...call, function: { ...fn, name } } : value;
}

/** Namespace declarations, forced choices and replayed calls as one contract. */
export function prepareStarAiClaudeTools(body: JsonObject) {
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const calls = messages.flatMap(message => {
    const value = object(message).tool_calls;
    return Array.isArray(value) ? value : [];
  });
  const names = new Set<string>();
  for (const value of [...tools, ...calls, body.tool_choice]) {
    const name = object(object(value).function).name;
    if (typeof name === "string") names.add(name);
  }
  for (const value of messages) {
    const message = object(value);
    if (message.role === "tool" && typeof message.name === "string") names.add(message.name);
  }
  const outbound = new Map<string, string>();
  const inbound = new Map<string, string>();
  const used = new Set(names);
  for (const name of [...names].sort()) {
    if (nativeTools.has(name) || name.startsWith("mcp__")) continue;
    const base = `mcp__starai__${name.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
    let alias = base;
    let salt = 0;
    while (alias.length > 64 || used.has(alias)) {
      const hash = createHash("sha256").update(`${name}\0${salt++}`).digest("hex").slice(0, 12);
      alias = `${base.slice(0, 51)}_${hash}`;
    }
    used.add(alias);
    outbound.set(name, alias);
    inbound.set(alias, name);
  }
  if (!outbound.size) return { body, inbound };
  return {
    inbound,
    body: {
      ...body,
      ...(Array.isArray(body.tools) && { tools: tools.map(tool => renameFunction(tool, outbound)) }),
      ...(body.tool_choice !== undefined && { tool_choice: renameFunction(body.tool_choice, outbound) }),
      ...(Array.isArray(body.messages) && { messages: messages.map(value => {
        const message = object(value);
        const name = message.role === "tool" && typeof message.name === "string" ? outbound.get(message.name) : undefined;
        return {
          ...message,
          ...(name && { name }),
          ...(Array.isArray(message.tool_calls) && {
            tool_calls: message.tool_calls.map(call => renameFunction(call, outbound)),
          }),
        };
      }) }),
    },
  };
}

/** Restore tool names without changing arguments, IDs, usage or stop semantics. */
export async function restoreStarAiClaudeTools(response: Response, names: ReadonlyMap<string, string>): Promise<Response> {
  if (!response.ok || !response.body || !names.size) return response;
  const mime = response.headers.get("content-type")?.split(";")[0]?.trim();
  if (mime !== "application/json" && mime !== "text/event-stream") return response;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  const init = { status: response.status, statusText: response.statusText, headers };
  if (mime === "application/json") {
    const data: unknown = await response.json();
    const choices = object(data).choices;
    if (Array.isArray(choices)) {
      for (const choice of choices) {
        const message = object(object(choice).message);
        if (Array.isArray(message.tool_calls)) {
          message.tool_calls = message.tool_calls.map(call => renameFunction(call, names));
        }
      }
    }
    return new Response(JSON.stringify(data), init);
  }

  // A tool name may span several SSE events and TCP chunks. Buffer only its
  // unresolved prefix; text and argument deltas keep flowing immediately.
  const pending = new Map<number, Map<number, string>>();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  const rewriteFrame = (frame: string): string => {
    const lines = frame.split(/\r?\n/);
    const data = lines.filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
    if (!data || data === "[DONE]") return frame;
    let parsed: unknown;
    try { parsed = JSON.parse(data); } catch { return frame; }
    const choices = object(parsed).choices;
    if (!Array.isArray(choices)) return frame;
    let changed = false;
    for (const value of choices) {
      const choice = object(value);
      const choiceIndex = typeof choice.index === "number" ? choice.index : 0;
      const delta = object(choice.delta);
      const fragments = pending.get(choiceIndex) ?? new Map<number, string>();
      pending.set(choiceIndex, fragments);
      if (Array.isArray(delta.tool_calls)) {
        for (const value of delta.tool_calls) {
          const call = object(value);
          const fn = object(call.function);
          if (typeof fn.name !== "string") continue;
          const index = typeof call.index === "number" ? call.index : 0;
          const name = (fragments.get(index) ?? "") + fn.name;
          const local = names.get(name);
          if (local) {
            fn.name = local;
            fragments.delete(index);
            changed = true;
          } else if ([...names.keys()].some(alias => alias.startsWith(name))) {
            fragments.set(index, name);
            delete fn.name;
            changed = true;
          } else if (fragments.has(index)) {
            fn.name = name;
            fragments.delete(index);
            changed = true;
          }
        }
      }
      if (choice.finish_reason && fragments.size) {
        const calls = Array.isArray(delta.tool_calls) ? delta.tool_calls : [];
        for (const [index, name] of fragments) calls.push({ index, function: { name } });
        choice.delta = { ...delta, tool_calls: calls };
        fragments.clear();
        changed = true;
      }
    }
    if (!changed) return frame;
    let written = false;
    const output: string[] = [];
    for (const line of lines) {
      if (!line.startsWith("data:")) output.push(line);
      else if (!written) {
        output.push(`data: ${JSON.stringify(parsed)}`);
        written = true;
      }
    }
    return output.join("\n");
  };
  const transform = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      let separator: RegExpExecArray | null;
      while ((separator = /\r?\n\r?\n/.exec(buffer))) {
        controller.enqueue(encoder.encode(rewriteFrame(buffer.slice(0, separator.index)) + separator[0]));
        buffer = buffer.slice(separator.index + separator[0].length);
      }
    },
    flush(controller) {
      buffer += decoder.decode();
      if (buffer) controller.enqueue(encoder.encode(rewriteFrame(buffer)));
    },
  });
  return new Response(response.body.pipeThrough(transform), init);
}
