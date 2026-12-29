import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { describe, expect, it, vi } from "vitest";
import {
  buildPostCompactionRestoration,
  extractLoadedSkills,
  withoutLegacyRestoration,
} from "./compaction-restoration.js";
import { estimateOutputCapInputTokens } from "./output-cap.js";

describe("compaction-restoration", () => {
  it.each([8000, 16384, 49152])("fits long CJK plans with headers into one fifth of %i tokens", async hardLimit => {
    const block = await buildPostCompactionRestoration({
      sessionId: "s", mode: "agent", host: { call: vi.fn() }, budget: { hardLimit },
      fileOps: { edited: new Set(), written: new Set(), read: new Set() },
      messagesToSummarize: [],
      activeApprovedPlan: { title: "实施计划", relativePath: "plan.md", plan: "中文计划".repeat(3000) },
    });
    expect(block).toContain("Restored Approved Plan");
    expect(block).toContain("中文计划");
    expect(block).toMatch(/<\/post-compaction-context>$/);
    expect(estimateOutputCapInputTokens({ messages: [{ role: "user", content: block! }] }))
      .toBeLessThanOrEqual(Math.floor(hardLimit * 0.2));
  });

  it("removes only the generated snapshot suffix from a legacy summary", () => {
    const summary = "Keep this example: <post-compaction-context>text</post-compaction-context>";
    const legacy = `${summary}\n\n<post-compaction-context>\nAutomatically restored working state (plan, loaded skills, and fresh snapshots of active files):\n\nOld plan\n</post-compaction-context>`;
    expect(withoutLegacyRestoration(legacy)).toBe(summary);
    expect(withoutLegacyRestoration(summary)).toBe(summary);
    expect(withoutLegacyRestoration(`${legacy}\nNew text`)).toBe(`${legacy}\nNew text`);
  });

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

  it.each(["ab12", undefined, "not-a-tag"])("renders only validated structured file tags (%s)", async tag => {
    const block = await buildPostCompactionRestoration({
      sessionId: "fixture", mode: "agent", workspaceRoot: "/workspace",
      host: { call: vi.fn().mockResolvedValue({ ok: true, content: { tag, totalLines: 27, content: "1:live" } }) },
      budget: { hardLimit: 8192 }, messagesToSummarize: [],
      fileOps: { edited: new Set(["live.ts"]), written: new Set(), read: new Set() },
    });
    const metadata = tag === "ab12" ? "tag: AB12, 27 lines total" : "27 lines total";
    expect(block).toContain(`#### File \`live.ts\` (${metadata})\n1:live`);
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
