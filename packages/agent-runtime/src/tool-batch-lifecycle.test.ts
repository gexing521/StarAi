import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlanExecution, UiMessage } from "@pi-desktop/shared";
import { DesktopAgentRuntime } from "./runtime.js";

interface Call { id: string; name: string; args: Record<string, unknown> }
type WireMessage = { role: string; content: unknown; tool_call_id?: string };
const read = (id: string): Call => ({ id, name: "Read", args: { path: `${id}.txt` } });
const runtimes: DesktopAgentRuntime[] = [];

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.dispose();
  vi.unstubAllGlobals();
});

const stall = Symbol("wait for stop");
function fixture(responses: Array<Call[] | string | typeof stall>, size = 0, history?: UiMessage[]) {
  const requests: WireMessage[][] = [];
  const checkpoints: string[] = [];
  const checkpointTokens: number[] = [];
  const dispatched: Array<{ toolCallId: string; fileBatchTicket?: string }> = [];
  const trace: string[] = [];
  const baseUrl = "http://fixture.invalid/v1";
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = input instanceof Request ? await input.clone().text() : String(init?.body);
    requests.push(JSON.parse(body).messages as WireMessage[]);
    const reply = responses.shift() ?? "Finished.";
    if (reply === stall) {
      const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      if (!signal) throw new Error("Missing request cancellation signal");
      return new Promise<Response>((_, reject) => {
        signal.throwIfAborted();
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }
    const delta = typeof reply === "string" ? { role: "assistant", content: reply } : {
      role: "assistant", tool_calls: reply.map(({ name, args, id }, index) => ({
        index, id, type: "function", function: { name, arguments: JSON.stringify(args) },
      })),
    };
    const chunk = (value: unknown, finish: string | null) => `data: ${JSON.stringify({
      id: "response", model: "fixture", object: "chat.completion.chunk", created: 1,
      choices: [{ index: 0, delta: value, finish_reason: finish }],
    })}\n\n`;
    return new Response(chunk(delta, null) + chunk({}, typeof reply === "string" ? "stop" : "tool_calls") + "data: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    });
  });
  const runtime = new DesktopAgentRuntime({
    sessionId: "fixture", mode: "agent", thinkingLevel: "off", compactionStrategy: "summary", history,
    provider: { id: "fixture", name: "Fixture", modelId: "fixture", baseUrl, apiKey: "fixture", apiStyle: "openai-chat",
      supportsReasoning: false, supportedThinkingLevels: ["off"], modelConfig: {
        source: "generic", name: "Fixture", baseUrl, reasoning: false, input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65_536, maxTokens: 8_192,
      } },
    commandShell: { id: "bash", label: "Bash", dialect: "posix", available: true, isDefault: true },
    host: { async call<T>(method: string, params?: unknown): Promise<T> {
      const call = params as { toolCallId: string; fileBatchTicket?: string };
      trace.push(method);
      if (method === "tools.fileBatchCapabilities") return { version: 1, supported: true } as T;
      if (method === "tools.fileBatchRegister") return { ticket: `ticket:${call.toolCallId}` } as T;
      if (method === "tools.execute") {
        dispatched.push(call);
        return { ok: true, content: `Result ${call.toolCallId}: ${"x".repeat(size)}` } as T;
      }
      if (method === "session.appendCompaction") {
        const { compaction } = params as { compaction: { summary: string; details: { contextTokens: number } } };
        checkpoints.push(compaction.summary);
        checkpointTokens.push(compaction.details.contextTokens);
      }
      return undefined as T;
    } },
    onEvent: () => {},
  });
  runtimes.push(runtime);
  return { runtime, requests, dispatched, trace, checkpoints, checkpointTokens };
}

describe("streamed tool batch lifecycle", () => {
  it("executes reused provider IDs once each under their final sealed tickets", async () => {
    const f = fixture([[read("again")], [read("again")], "Done."]);
    await f.runtime.prompt("Inspect twice.");
    const ids = f.dispatched.map(c => c.toolCallId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(f.trace).toContain("tools.fileBatchSeal");
    expect(f.trace.indexOf("tools.fileBatchSeal")).toBeLessThan(f.trace.indexOf("tools.execute"));
    for (const call of f.dispatched) expect(call.fileBatchTicket).toBe(`ticket:${call.toolCallId}`);
    expect(f.requests.at(-1)?.filter(m => m.role === "tool").map(m => m.tool_call_id)).toEqual(ids);
  });

  it("does not dispatch the read prefix of a rejected mode transition batch", async () => {
    const f = fixture([[read("blocked"), { id: "plan", name: "EnterPlanMode", args: {} }], "Done."]);
    await f.runtime.prompt("Inspect before planning.");
    expect(JSON.stringify(f.requests.at(-1))).toContain("only tool call");
    expect(f.dispatched).toEqual([]);
  });

  it("delivers all eight fresh results before pruning older output under pressure", async () => {
    const calls = Array.from({ length: 8 }, (_, index) => read(`chapter-${index}`));
    const f = fixture([calls, "Compared all chapters."], 13_500);
    await f.runtime.prompt("Compare eight chapters.");
    expect(f.dispatched).toHaveLength(8);
    const outputs = f.requests[1]?.filter(m => m.role === "tool") ?? [];
    expect(outputs).toHaveLength(8);
    for (const [index, result] of outputs.entries()) {
      expect(String(result.content).startsWith(`Result chapter-${index}:`)).toBe(true);
    }
  });
});

it("rebuilds a pruned request from restored history before full compaction and retains it across turns", async () => {
  const createdAt = "2026-11-13T00:00:00.000Z";
  const history: UiMessage[] = [
    { id: "user", role: "user", content: "Read eight files.", createdAt },
    { id: "reader", role: "assistant", content: "Reading.", createdAt },
    ...Array.from({ length: 8 }, (_, i): UiMessage => {
      const content = `Original ${i}: ${"x".repeat(11_000)}`;
      return { id: `read-${i}`, role: "tool", content, createdAt, toolName: "Read", toolCallId: `call-${i}`,
        toolArgs: { path: `${i}.txt` }, toolStatus: "success", toolResult: { content: [{ type: "text", text: content }] } };
    }),
    { id: "done", role: "assistant", content: "Compared.", createdAt,
      usage: { inputTokens: 48_500, outputTokens: 10, totalTokens: 48_510 } },
  ];
  const f = fixture([[read("latest")], "Done.", "Another answer."], 0, history);
  await f.runtime.prompt("Check again.");
  await f.runtime.prompt("Any other notes?");
  expect(f.checkpoints).toHaveLength(0);
  expect(f.requests).toHaveLength(3);
  for (const request of f.requests) {
    const results = request.filter(m => m.role === "tool");
    expect(results[0]?.content).toContain("[Cleared old Read result");
    expect(results[7]?.content).toContain("Original 7:");
  }
  expect(history[2]?.content).toContain("Original 0:");
  expect(history.at(-1)?.usage?.totalTokens).toBe(48_510);
});

it.each(["", "I will read the file now."])("consumes a recovery nudge before the tool follow-up (%s)", async first => {
  const f = fixture([[read("initial")], first, [read("recovered")], "Finished."]);
  await f.runtime.prompt("Inspect the file and report.");
  expect(f.dispatched).toHaveLength(2);
  expect(f.requests).toHaveLength(4);
  expect(JSON.stringify(f.requests[2])).toMatch(/<(?:no_output|progress_only)_recovery>/);
  expect(f.requests[3]?.at(-1)?.role).toBe("tool");
  expect(JSON.stringify(f.requests[3])).not.toMatch(/<(?:no_output|progress_only)_recovery>/);
});

const execution: PlanExecution = {
  id: "first", proposalId: "proposal", sessionId: "fixture", kind: "plan", title: "Plan A",
  plan: "Do the first task.", question: "Proceed?", targetPermissionMode: "ask", state: "running",
  artifact: { relativePath: "plan-a.md", sizeBytes: 18, sha256: "fixture" },
};

it("restores an approved plan only during its own execution, never on a later checkpoint", async () => {
  const f = fixture([[{ id: "new", name: "new_context", args: {} }], "In progress.", "Done.", "Completed B.", "Task B summary."]);
  await f.runtime.executeApprovedPlan(execution, "turn-a");
  expect(JSON.stringify(f.requests[2])).toContain("Restored Approved Plan (plan-a.md: Plan A)");
  expect(f.checkpoints[0]).not.toContain("<post-compaction-context>");
  await f.runtime.prompt("Unrelated task B.", "b", "turn-b");
  await f.runtime.compactManually();
  expect(f.checkpoints).toHaveLength(2);
  expect(JSON.stringify(f.requests.slice(3))).not.toContain("Restored Approved Plan");
  expect(f.checkpoints[1]).not.toContain("Restored Approved Plan");
});

it("expires the approved snapshot when Stop interrupts the executing request", async () => {
  const f = fixture([stall, "Completed B.", "Task B summary."]);
  const running = f.runtime.executeApprovedPlan(execution, "turn-a");
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  await f.runtime.abort();
  await running;
  await f.runtime.prompt("Unrelated task B.", "b", "turn-b");
  await f.runtime.compactManually();
  expect(f.checkpoints).toHaveLength(1);
  expect(f.checkpoints[0]).not.toContain("Restored Approved Plan");
});

it("drops optional restoration before it can trigger another automatic checkpoint", async () => {
  // The summary plus retained request fits; a second copy of the approved
  // plan in the optional restoration would take it past the 90% trigger.
  const summary = "摘".repeat(26_000);
  const f = fixture([[{ id: "new", name: "new_context", args: {} }], summary, "Done."]);
  await f.runtime.executeApprovedPlan({ ...execution, plan: "做".repeat(7_000) }, "turn-a");
  expect(f.checkpoints).toHaveLength(1);
  expect(f.checkpoints[0]).toContain(summary);
  expect(f.checkpointTokens[0]).toBeLessThan(Math.floor(49_152 * 0.9));
  expect(JSON.stringify(f.requests[2])).not.toContain("Restored Approved Plan");
});

it("counts the rendered CJK summary in the post-compaction budget", async () => {
  const measure = async (summary: string) => {
    const f = fixture(["Finished.", summary]);
    await f.runtime.prompt("Describe the result.");
    await f.runtime.compactManually();
    expect(f.checkpoints[0]).toContain(summary);
    return f.checkpointTokens[0];
  };
  const baseline = await measure("Done.");
  const cjk = await measure(`Done.${"总结".repeat(2500)}`);
  expect(cjk - baseline).toBeGreaterThanOrEqual(4_900);
});
