import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { describe, expect, it, vi } from "vitest";
import {
  buildPostCompactionRestoration,
  extractLoadedSkills,
} from "./compaction-restoration.js";

describe("compaction-restoration", () => {
  it("extracts deduplicated non-error Skill tool documents", () => {
    const messages: AgentMessage[] = [
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "s1", name: "Skill", arguments: { id: "ops/deploy" } },
          { type: "toolCall", id: "s2", name: "Skill", arguments: { id: "ops/bad" } },
        ],
        api: "anthropic-messages",
        provider: "p",
        model: "m",
        stopReason: "toolUse",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        timestamp: 1,
      } as AgentMessage,
      {
        role: "toolResult",
        toolCallId: "s1",
        toolName: "Skill",
        content: [{ type: "text", text: "# Deploy Skill\nAlways run health checks." }],
        isError: false,
        timestamp: 2,
      } as AgentMessage,
      {
        role: "toolResult",
        toolCallId: "s2",
        toolName: "Skill",
        content: [{ type: "text", text: "not found" }],
        isError: true,
        timestamp: 3,
      } as AgentMessage,
    ];

    const skills = extractLoadedSkills(messages);
    expect(skills).toEqual([
      { id: "ops/deploy", content: "# Deploy Skill\nAlways run health checks." },
    ]);
  });

  it("restores active approved plan, loaded skills, and live-tagged active files within budget", async () => {
    const hostCall = vi.fn(async (_method: string, params: { args?: { path?: string } }) => ({
      ok: true,
      content: { content: `[${params.args?.path}#AB12]\n1:export const live = true;\n` },
    }));

    const messages: AgentMessage[] = [
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "sk1", name: "Skill", arguments: { id: "review/qa" } }],
        api: "anthropic-messages",
        provider: "p",
        model: "m",
        stopReason: "toolUse",
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        timestamp: 1,
      } as AgentMessage,
      {
        role: "toolResult",
        toolCallId: "sk1",
        toolName: "Skill",
        content: [{ type: "text", text: "Verify all edge cases before reporting." }],
        isError: false,
        timestamp: 2,
      } as AgentMessage,
    ];

    const block = await buildPostCompactionRestoration({
      sessionId: "sess-1",
      turnId: "turn-1",
      mode: "agent",
      host: { call: hostCall as any },
      budget: { hardLimit: 100_000 },
      fileOps: {
        edited: new Set(["src/core.ts"]),
        written: new Set(["src/new.ts"]),
        read: new Set(["README.md"]),
      },
      messagesToSummarize: messages,
      activeApprovedPlan: {
        title: "Phase 1 Harness Upgrade",
        relativePath: ".pi/plan/phase1.md",
        plan: "1. Add microcompact\n2. Add restoration",
      },
      workspaceRoot: "/workspace",
    });

    expect(block).toBeDefined();
    expect(block).toContain("<post-compaction-context>");
    expect(block).toContain("Phase 1 Harness Upgrade");
    expect(block).toContain("Skill `review/qa`");
    expect(block).toContain("[src/core.ts#AB12]");
    expect(block).toContain("[src/new.ts#AB12]");
    expect(hostCall).toHaveBeenCalledWith(
      "tools.execute",
      expect.objectContaining({
        toolName: "Read",
        workspaceOnly: true,
        args: expect.objectContaining({ path: "src/core.ts" }),
      }),
      expect.any(Number),
    );
  });

  it("skips workspace file re-reads when no workspaceRoot is active", async () => {
    const hostCall = vi.fn();
    const block = await buildPostCompactionRestoration({
      sessionId: "sess-no-ws",
      mode: "agent",
      host: { call: hostCall as any },
      budget: { hardLimit: 100_000 },
      fileOps: { edited: new Set(["a.ts"]), written: new Set(), read: new Set() },
      messagesToSummarize: [],
    });
    expect(block).toBeUndefined();
    expect(hostCall).not.toHaveBeenCalled();
  });
});
