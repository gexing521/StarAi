import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { describe, expect, it, vi } from "vitest";
import {
  buildForkedSubagentTools,
  canForkParentCache,
  formatForkedSubagentBrief,
  snapshotSettledParentMessages,
} from "./fork-subagent.js";
import { DesktopAgentRuntime } from "./runtime.js";

function dummyTool(name: string): AgentTool {
  return {
    name,
    label: name,
    description: name,
    parameters: Type.Object({}),
    execute: vi.fn(async () => ({ content: [{ type: "text" as const, text: `${name}:ok` }], details: {} })),
  };
}

describe("fork-subagent", () => {
  it("snapshots settled parent history while stripping the open trailing Task toolCall", () => {
    const messages: AgentMessage[] = [
      { role: "system", content: "SYS", timestamp: 1 } as AgentMessage,
      { role: "user", content: "inspect app", timestamp: 2 },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "read-1", name: "Read", arguments: { path: "a.ts" } }],
        api: "anthropic-messages",
        provider: "starai-managed",
        model: "claude-sonnet-4-6",
        stopReason: "toolUse",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        timestamp: 3,
      } as AgentMessage,
      {
        role: "toolResult",
        toolCallId: "read-1",
        toolName: "Read",
        content: [{ type: "text", text: "file body" }],
        isError: false,
        timestamp: 4,
      } as AgentMessage,
      // Open assistant message that spawned `Task` (no toolResult yet):
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "task-1", name: "Task", arguments: { agent: "explorer", task: "x" } }],
        api: "anthropic-messages",
        provider: "starai-managed",
        model: "claude-sonnet-4-6",
        stopReason: "toolUse",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        timestamp: 5,
      } as AgentMessage,
    ];

    const settled = snapshotSettledParentMessages(messages);
    expect(settled).toHaveLength(4);
    expect(settled.at(-1)?.role).toBe("toolResult");
  });

  it("preserves exact parent tool ordering for cache hits while denying disallowed/recursive tools", async () => {
    const parentTools = [dummyTool("Read"), dummyTool("Write"), dummyTool("Task"), dummyTool("Grep")];
    const allowedScoped = [dummyTool("Read"), dummyTool("Grep"), dummyTool("Task")]; // Task must still be stripped!

    const { tools, allowedNames } = buildForkedSubagentTools(parentTools, allowedScoped);
    expect(tools.map((t) => t.name)).toEqual(["Read", "Write", "Task", "Grep"]);
    expect([...allowedNames].sort()).toEqual(["Grep", "Read"]);

    const readRes = await tools[0]!.execute("c1", {}, new AbortController().signal);
    expect(readRes.isError).toBeFalsy();

    const writeRes = await tools[1]!.execute("c2", {}, new AbortController().signal);
    expect(writeRes.isError).toBe(true);
    expect((writeRes.content[0] as { text: string }).text).toContain("disabled for this forked subagent");

    const taskRes = await tools[2]!.execute("c3", {}, new AbortController().signal);
    expect(taskRes.isError).toBe(true);
  });

  it("checks same provider+model before cache fork and formats brief with write scope", () => {
    expect(
      canForkParentCache({
        parentProviderId: "starai-managed",
        parentModelId: "claude-sonnet-4-6",
        childProviderId: "starai-managed",
        childModelId: "claude-sonnet-4-6",
      }),
    ).toBe(true);
    expect(
      canForkParentCache({
        parentProviderId: "starai-managed",
        parentModelId: "claude-sonnet-4-6",
        childProviderId: "starai-managed",
        childModelId: "gpt-5.4",
      }),
    ).toBe(false);

    const brief = formatForkedSubagentBrief({
      definition: {
        name: "code-reviewer",
        source: "builtin",
        description: "Review changes",
        prompt: "Check edge cases.",
        tools: ["Read", "Grep"],
        permission: "ask",
      },
      brief: "Audit auth.ts",
      allowedToolNames: ["Read", "Grep"],
      writeScope: [],
    });
    expect(brief).toContain('<forked_subagent_task role="code-reviewer">');
    expect(brief).toContain("READ-ONLY");
    expect(brief).toContain("Audit auth.ts");
  });

  it("DesktopAgentRuntime Task supports contextMode=fork + isolation=worktree on non-isolated sessions", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const sse = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","content":[],"model":"claude-sonnet-4-6","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":100,"output_tokens":0,"cache_read_input_tokens":80,"cache_creation_input_tokens":0}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Forked analysis complete."}}\n\n',
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":12}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ].join("");
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        if (chunks.length > 0) {
          capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(sse);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    const hostCalls: Array<{ method: string; params: unknown }> = [];
    const runtime = new DesktopAgentRuntime({
      sessionId: "fork-e2e-session",
      mode: "agent",
      thinkingLevel: "off",
      projectPath: "/non-isolated-repo",
      // Intentionally omit workspaceRoot to prove standalone worktree isolation works!
      provider: {
        id: "starai-managed",
        name: "StarAI",
        vendorKey: "anthropic",
        modelId: "claude-sonnet-4-6",
        baseUrl: `http://127.0.0.1:${port}`,
        apiKey: "test-key",
        apiStyle: "anthropic_messages",
        supportsReasoning: false,
        supportedThinkingLevels: ["off"],
      },
      commandShell: {
        id: "bash",
        label: "Bash",
        dialect: "posix",
        available: true,
        isDefault: true,
      },
      history: [
        {
          id: "u1",
          role: "user",
          content: "Prior settled parent context about auth.ts",
          createdAt: new Date().toISOString(),
          status: "complete",
        },
        {
          id: "a1",
          role: "assistant",
          content: "Noted auth.ts details.",
          createdAt: new Date().toISOString(),
          status: "complete",
        },
      ],
      subagents: [
        {
          name: "explorer",
          source: "builtin",
          description: "Read-only repo explorer",
          prompt: "Explore cleanly.",
          tools: ["Read", "Grep"],
          permission: "ask",
        },
      ],
      host: {
        async call<T>(method: string, params?: unknown): Promise<T> {
          hostCalls.push({ method, params });
          if (method === "tools.fileBatchCapabilities") {
            return { version: 1, supported: false } as T;
          }
          if (method === "worktree.delegate.create") {
            return { worktree: { branch: "pi-desktop/fork-1", status: "active" } } as T;
          }
          if (method === "worktree.delegate.settle") {
            return { settlement: { result: "review", path: "/checkouts/fork-1", branch: "pi-desktop/fork-1" } } as T;
          }
          return undefined as T;
        },
      },
      onEvent: () => {},
    });

    try {
      const tools = (runtime as unknown as { agent: { state: { tools: AgentTool[] } } }).agent.state.tools;
      const taskTool = tools.find((t) => t.name === "Task")!;
      const waitTool = tools.find((t) => t.name === "TaskWait")!;
      expect(taskTool).toBeDefined();

      // Combining resume + fork is forbidden.
      const invalid = await taskTool.execute("bad-1", {
        agent: "explorer",
        task: "nope",
        resume: "old-id",
        contextMode: "fork",
      });
      expect((invalid.details as { error?: string })?.error).toContain("cannot be combined with `resume`");

      const started = await taskTool.execute("fork-1", {
        agent: "explorer",
        task: "Inspect auth.ts token flow",
        contextMode: "fork",
        isolation: "worktree",
      });
      expect((started.details as { error?: string })?.error).toBeUndefined();
      const delegationId = (started.details as { delegationId: string }).delegationId;
      expect(delegationId).toBeTruthy();
      const waited = await waitTool.execute("wait-1", {
        delegationIds: [delegationId],
        timeoutSeconds: 5,
      });
      const report = (waited.content[0] as { text: string }).text;
      expect(report).toContain("Forked analysis complete.");
      expect(report).toContain("/checkouts/fork-1 (branch pi-desktop/fork-1)");
      expect(report).toContain("No automatic commit or merge");

      // Standalone delegate worktree was created AND settled even without session workspaceRoot.
      expect(hostCalls.some((c) => c.method === "worktree.delegate.create")).toBe(true);
      expect(hostCalls.some((c) => c.method === "worktree.delegate.settle")).toBe(true);

      // Outbound child request preserves Anthropic 2-block system cache boundary,
      // parent tool ordering, and settled parent conversation prefix.
      expect(capturedBodies.length).toBeGreaterThanOrEqual(1);
      const body = capturedBodies[0]!;
      expect(Array.isArray(body.system)).toBe(true);
      const sysBlocks = body.system as Array<{ text?: string; cache_control?: { ttl?: string } }>;
      expect(sysBlocks.length).toBeGreaterThanOrEqual(2);
      expect(sysBlocks[0]?.cache_control).toBeDefined();
      expect(sysBlocks[0]?.cache_control?.ttl).toBeUndefined();

      const wireToolNames = (body.tools as Array<{ name: string }>).map((t) => t.name);
      expect(wireToolNames).toEqual(tools.map((t) => t.name));

      const wireMessages = body.messages as Array<{ role: string; content: unknown }>;
      expect(wireMessages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
      expect(JSON.stringify(wireMessages[0])).toContain("Prior settled parent context about auth.ts");
      const lastBlocks = wireMessages[2]?.content as Array<{ text?: string }>;
      expect(lastBlocks[0]?.text).toContain('<forked_subagent_task role="explorer">');
    } finally {
      await runtime.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
