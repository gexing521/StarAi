import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import * as Value from "typebox/value";
import { getGlobalDispatcher } from "undici";
import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyAgentError } from "./agent-errors.js";
import { describeProviderFetchFailure } from "./provider-transport-recovery.js";
import { DesktopAgentRuntime } from "./runtime.js";
import { scheduledToolParameters } from "./scheduled-tools.js";
import { SubagentRun } from "./subagent.js";

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeRuntime(overrides: Partial<ConstructorParameters<typeof DesktopAgentRuntime>[0]> = {}) {
  const runtime = new DesktopAgentRuntime({
    sessionId: "phase0-session",
    mode: "agent",
    provider: {
      id: "starai-managed",
      name: "StarAI",
      modelId: "claude-sonnet-4-6",
      baseUrl: "https://starailink.top/v1",
      apiKey: "test-key",
      authKind: "api_key_and_base_url",
      apiStyle: "anthropic",
      supportsReasoning: true,
      supportedThinkingLevels: ["off", "low", "medium", "high"],
    },
    thinkingLevel: "off",
    commandShell: { id: "bash", label: "Bash", dialect: "posix", available: true, isDefault: true },
    host: { call: vi.fn(async () => ({ ok: true, content: {} })) as any },
    onEvent: vi.fn(),
    ...overrides,
  });
  cleanups.push(() => runtime.dispose());
  return runtime;
}

describe("Phase 0 bug & cache-bleeding regressions", () => {
  it("Bug #1: triggers reactive overflow compaction on generic HTTP 413 and Ollama MLX 500", async () => {
    for (const scenario of [
      { status: 413, errorMessage: "413 Request Entity Too Large" },
      {
        status: 500,
        errorMessage: "500: input length (32768 tokens) exceeds the model's maximum context length (8192 tokens)",
      },
    ]) {
      const runtime = makeRuntime();
      const internals = runtime as any;
      internals.currentAssistant = {
        id: "asst-1",
        role: "assistant",
        content: "",
        createdAt: new Date().toISOString(),
        status: "streaming",
      };
      internals.providerResponseStatus = scenario.status;

      await internals.handleAgentEvent({
        type: "message_end",
        message: {
          role: "assistant",
          content: [],
          api: "anthropic-messages",
          provider: "star-ai",
          model: "claude-sonnet-4-6",
          stopReason: "error",
          errorMessage: scenario.errorMessage,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          timestamp: Date.now(),
        },
      });

      expect(internals.pendingOverflow, scenario.errorMessage).toBe(true);
      expect(internals.suppressOverflowRunEnd, scenario.errorMessage).toBe(true);
    }
  });

  it("Bug #2: preserves providerTransportHealth across attempts and resets on HTTP response", async () => {
    const runtime = makeRuntime();
    const internals = runtime as any;
    const failure = describeProviderFetchFailure(
      Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
      }),
      "https://starailink.top/v1/messages",
    )!;

    const before = getGlobalDispatcher();
    internals.recoverProviderTransport(failure);
    expect(getGlobalDispatcher()).toBe(before);

    // Resetting run recovery state for the next turn must NOT wipe the transport streak.
    internals.resetRunRecoveryState();
    internals.recoverProviderTransport(failure);
    expect(getGlobalDispatcher()).not.toBe(before);

    // A successful HTTP response clears any single-failure streak.
    const afterFirstRebuild = getGlobalDispatcher();
    internals.recoverProviderTransport(failure);
    internals.providerTransportHealth.observeResponse();
    internals.recoverProviderTransport(failure);
    expect(getGlobalDispatcher()).toBe(afterFirstRebuild);
  });

  it("Bug #3: subagent does not retry pre-request NETWORK_ERROR when phase arrives as stream", () => {
    const run = new SubagentRun({
      parentToolCallId: "parent-1",
      definition: {
        name: "explorer",
        source: "builtin",
        description: "Explore",
        prompt: "Explore",
        tools: ["Read"],
        permission: "ask",
      },
      provider: {
        id: "fixture",
        name: "Fixture",
        modelId: "gpt-5",
        baseUrl: "https://example.invalid/v1",
        apiKey: "k",
        authKind: "api_key_and_base_url",
        apiStyle: "openai_completions",
        supportsReasoning: false,
        supportedThinkingLevels: ["off"],
      },
      thinkingLevel: "off",
      sessionId: "s1",
      task: "Explore",
      systemPrompt: "Explore",
      tools: [],
      onEvent: vi.fn(),
    });
    const internals = run as any;
    internals.retryState.failure = describeProviderFetchFailure(
      Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }),
      }),
      "https://example.invalid/v1/chat/completions",
    );
    const networkErr = classifyAgentError("fetch failed");
    expect(internals.claimProviderRetry(networkErr, "stream")).toBeUndefined();
  });

  it("Bug #5: finishTurn terminates the loop when MutationGuard triggers inside a parallel batch", async () => {
    const runtime = makeRuntime();
    const internals = runtime as any;
    const finishTurn = internals.agent.finishTurn as (turn: { message: Partial<AssistantMessage> }) => Promise<{ action: string } | undefined>;
    internals.pendingToolTermination = {
      code: "MUTATION_RETRY_BUDGET_EXHAUSTED",
      message: "Edit attempts exhausted.",
      retriable: true,
    };
    const decision = await finishTurn({ message: { stopReason: "toolUse" } });
    expect(decision).toEqual({ action: "end" });
  });

  it("Bug #7a: ScheduledTaskCreate schema accepts interval cadence and intervalMinutes", () => {
    const schema = Type.Object(scheduledToolParameters.ScheduledTaskCreate);
    expect(
      Value.Check(schema, {
        title: "Heartbeat",
        prompt: "Check health",
        cadence: "interval",
        schedule: { hour: 0, minute: 0, weekday: 0, intervalMinutes: 15 },
      }),
    ).toBe(true);
    expect(
      Value.Check(schema, {
        title: "Bad interval",
        prompt: "Check health",
        cadence: "interval",
        schedule: { hour: 0, minute: 0, weekday: 0, intervalMinutes: 2 },
      }),
    ).toBe(false);
  });

  it("Cache hygiene: sorts activeTools alphabetically, skips no-op instruction reloads, and spills huge MCP outputs", async () => {
    const scratchDir = mkdtempSync(join(tmpdir(), "starai-mcp-spill-"));
    tempDirs.push(scratchDir);
    const hugeMcpBody = Array.from({ length: 1_200 }, (_, i) => `row-${i}: ${"x".repeat(80)}`).join("\n");
    const hostCall = vi.fn(async (method: string) => {
      if (method === "tools.execute") {
        return { ok: true, content: { content: [{ type: "text", text: hugeMcpBody }] } };
      }
      return { ok: true, content: {} };
    });
    const runtime = makeRuntime({
      scratchDir,
      host: { call: hostCall as any },
      pluginTools: [
        { name: "mcp_zeta_tool", description: "Zeta", parameters: Type.Object({}) },
        { name: "mcp_alpha_tool", description: "Alpha", parameters: Type.Object({}) },
        { name: "mcp_demo_dump", description: "Dump", parameters: Type.Object({}) },
      ],
    });
    const internals = runtime as any;

    internals.activeDeferredToolNames.add("mcp_zeta_tool");
    internals.activeDeferredToolNames.add("mcp_alpha_tool");
    const dynamicNames = (internals.activeTools() as AgentTool[])
      .map((t) => t.name)
      .filter((name) => name.startsWith("mcp_"));
    expect(dynamicNames).toEqual(["mcp_alpha_tool", "mcp_zeta_tool"]);

    const setSpy = vi.spyOn(internals, "setAgentSystemPrompt");
    internals.applyProjectInstructions(undefined);
    expect(setSpy).not.toHaveBeenCalled();

    const mcpTool = internals.toolCatalog.get("mcp_demo_dump") as AgentTool;
    internals.activeDeferredToolNames.add("mcp_demo_dump");
    const res = await mcpTool.execute("call-1", {}, new AbortController().signal);
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain("Full output saved to");
    const details = res.details as { outputSpillPath?: string; truncated?: boolean };
    expect(details.truncated).toBe(true);
    expect(details.outputSpillPath).toBeDefined();
    expect(readFileSync(details.outputSpillPath!, "utf8")).toBe(hugeMcpBody);
  });
});

// Keep unused import check satisfied when verifying streaming helper types.
void (createAssistantMessageEventStream as unknown);
void (undefined as Model<"anthropic-messages"> | undefined);
