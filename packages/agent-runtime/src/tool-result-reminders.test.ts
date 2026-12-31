import { mkdtemp, rm, utimes, writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Context,
  type ToolCall,
} from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { DesktopAgentRuntime } from "./runtime.js";
import {
  computeNormalizedHashlineTag,
  DISK_SCAN_COOLDOWN_MS,
  TODO_REMINDER_TOOL_INTERVAL,
  ToolResultReminderTracker,
} from "./tool-result-reminders.js";

describe("ToolResultReminderTracker", () => {
  it("emits zero tokens on unchanged files or mtime-only touches, and reports real external edits exactly once", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pi-reminders-"));
    try {
      const target = join(workspace, "app.ts");
      const initial = "export const value = 1;\n";
      await writeFile(target, initial, "utf8");
      const initialTag = computeNormalizedHashlineTag(Buffer.from(initial, "utf8"));

      const tracker = new ToolResultReminderTracker();
      let now = 10_000;

      // 1. Initial Read registers watermark with 0 reminder output.
      const first = await tracker.observeToolResult({
        toolName: "Read",
        params: { path: "app.ts" },
        rawContent: { path: "app.ts", root: "workspace", tag: initialTag },
        ok: true,
        mode: "agent",
        workspaceRoot: workspace,
        now,
      });
      expect(first).toBeUndefined();

      // 2. Touching mtime (or adding trailing whitespace only) emits 0 tokens.
      const future = new Date(Date.now() + 5_000);
      await utimes(target, future, future);
      now += DISK_SCAN_COOLDOWN_MS + 50;
      const afterTouch = await tracker.observeToolResult({
        toolName: "Grep",
        params: { pattern: "value" },
        rawContent: { matches: [] },
        ok: true,
        mode: "agent",
        workspaceRoot: workspace,
        now,
      });
      expect(afterTouch).toBeUndefined();

      // 3. External IDE modification changes actual content -> reported once with stale tag.
      await writeFile(target, "export const value = 2;\n", "utf8");
      now += DISK_SCAN_COOLDOWN_MS + 50;
      const afterExternalEdit = await tracker.observeToolResult({
        toolName: "Glob",
        params: { pattern: "**/*.ts" },
        rawContent: { matches: ["app.ts"] },
        ok: true,
        mode: "agent",
        workspaceRoot: workspace,
        now,
      });
      expect(afterExternalEdit).toContain("<system-reminder>");
      expect(afterExternalEdit).toContain(`app.ts (tag ${initialTag} is stale)`);

      // 4. Subsequent tool calls without another external change emit 0 tokens.
      now += DISK_SCAN_COOLDOWN_MS + 50;
      const repeat = await tracker.observeToolResult({
        toolName: "Glob",
        params: { pattern: "**/*.ts" },
        rawContent: { matches: ["app.ts"] },
        ok: true,
        mode: "agent",
        workspaceRoot: workspace,
        now,
      });
      expect(repeat).toBeUndefined();

      // 5. Bash formatter modifying tracked file is scanned immediately without waiting for cooldown.
      await writeFile(target, "export const value = 3;\n", "utf8");
      now += 50; // Within DISK_SCAN_COOLDOWN_MS!
      const afterBashFormat = await tracker.observeToolResult({
        toolName: "Bash",
        params: { command: "pnpm format" },
        rawContent: { exitCode: 0, stdout: "" },
        ok: true,
        mode: "agent",
        workspaceRoot: workspace,
        now,
      });
      expect(afterBashFormat).toContain("<system-reminder>");
      expect(afterBashFormat).toContain("app.ts (tag ");

      // 6. Agent's own Edit/Write updates watermark instead of self-reporting.
      const ownContent = "export const value = 4;\n";
      await writeFile(target, ownContent, "utf8");
      const ownTag = computeNormalizedHashlineTag(Buffer.from(ownContent, "utf8"));
      now += DISK_SCAN_COOLDOWN_MS + 50;
      const ownEdit = await tracker.observeToolResult({
        toolName: "Edit",
        params: { path: "app.ts" },
        rawContent: { path: "app.ts", root: "workspace", tag: ownTag },
        ok: true,
        mode: "agent",
        workspaceRoot: workspace,
        now,
      });
      expect(ownEdit).toBeUndefined();

      // 7. External deletion is reported once and untracked.
      await unlink(target);
      now += DISK_SCAN_COOLDOWN_MS + 50;
      const afterDelete = await tracker.observeToolResult({
        toolName: "Glob",
        params: { pattern: "**/*.ts" },
        rawContent: { matches: [] },
        ok: true,
        mode: "agent",
        workspaceRoot: workspace,
        now,
      });
      expect(afterDelete).toContain("app.ts (deleted)");

      now += DISK_SCAN_COOLDOWN_MS + 50;
      const afterDeleteRepeat = await tracker.observeToolResult({
        toolName: "Glob",
        params: { pattern: "**/*.ts" },
        rawContent: { matches: [] },
        ok: true,
        mode: "agent",
        workspaceRoot: workspace,
        now,
      });
      expect(afterDeleteRepeat).toBeUndefined();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("anchors active TodoWrite checklists only on long stretches and caps reminders per turn", async () => {
    const tracker = new ToolResultReminderTracker();
    tracker.recordTodoWrite([
      { content: "Inspect schema", status: "completed" },
      { content: "Implement tolerant Edit matcher", status: "in_progress" },
      { content: "Run host and runtime test suites", status: "pending" },
    ]);

    for (let step = 1; step < TODO_REMINDER_TOOL_INTERVAL; step += 1) {
      const note = await tracker.observeToolResult({
        toolName: "Read",
        rawContent: "ok",
        ok: true,
        mode: "agent",
      });
      expect(note).toBeUndefined();
    }

    const tenth = await tracker.observeToolResult({
      toolName: "Grep",
      rawContent: "ok",
      ok: true,
      mode: "agent",
    });
    expect(tenth).toContain("<system-reminder>");
    expect(tenth).toContain('1/3 completed; in progress: "Implement tolerant Edit matcher"');

    // Completing all todos disables reminders completely (0 extra tokens).
    tracker.recordTodoWrite([
      { content: "Inspect schema", status: "completed" },
      { content: "Implement tolerant Edit matcher", status: "completed" },
      { content: "Run host and runtime test suites", status: "completed" },
    ]);
    for (let step = 0; step < TODO_REMINDER_TOOL_INTERVAL * 2; step += 1) {
      const note = await tracker.observeToolResult({
        toolName: "Read",
        rawContent: "ok",
        ok: true,
        mode: "agent",
      });
      expect(note).toBeUndefined();
    }
  });
});

describe("DesktopAgentRuntime append-only toolResult reminder wiring", () => {
  it("appends disk-change reminder to model toolResult text while keeping UI details clean and prior prefix untouched", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "pi-runtime-reminder-"));
    try {
      const filePath = join(workspace, "config.ts");
      const v1 = "export const port = 3000;\n";
      await writeFile(filePath, v1, "utf8");
      const tagV1 = computeNormalizedHashlineTag(Buffer.from(v1, "utf8"));

      const uiToolEnds: Array<{ toolCallId: string; details: unknown }> = [];
      const requests: Context[] = [];
      let callCount = 0;

      const hostCall = vi.fn(async (method: string, payload?: Record<string, unknown>) => {
        if (method !== "tools.execute") return undefined;
        callCount += 1;
        if (callCount === 1) {
          return {
            ok: true,
            content: {
              path: "config.ts",
              root: "workspace",
              tag: tagV1,
              content: `[config.ts#${tagV1}]\n1:export const port = 3000;`,
            },
          };
        }
        return {
          ok: true,
          content: { matches: ["config.ts"], count: 1, truncated: false },
        };
      });

      const runtime = new DesktopAgentRuntime({
        host: { call: hostCall as never },
        sessionId: "reminder-session",
        mode: "agent",
        projectPath: workspace,
        workspaceRoot: workspace,
        provider: {
          id: "local",
          name: "Local",
          baseUrl: "http://127.0.0.1:11434/v1",
          modelId: "local-model",
          apiKey: "",
          authKind: "none",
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
        thinkingLevel: "off",
        onEvent: (envelope) => {
          const event = envelope.event;
          if (event.type === "tool_end" && event.result && typeof event.result === "object") {
            uiToolEnds.push({
              toolCallId: event.toolCallId,
              details: (event.result as { details?: unknown }).details,
            });
          }
        },
      });

      let round = 0;
      const streamSimple = (_model: unknown, context: Context) => {
        requests.push({
          ...context,
          messages: structuredClone(context.messages),
        });
        round += 1;
        const toolCall: ToolCall | undefined =
          round === 1
            ? {
                type: "toolCall",
                id: "read-1",
                name: "Read",
                arguments: { path: "config.ts" },
              }
            : round === 2
              ? {
                  type: "toolCall",
                  id: "bash-2",
                  name: "Bash",
                  arguments: { command: "echo formatted" },
                }
              : undefined;
        const message: AssistantMessage = {
          role: "assistant",
          api: "openai-completions",
          provider: "local",
          model: "local-model",
          content: toolCall ? [toolCall] : [{ type: "text", text: "Done." }],
          usage: {
            input: 1,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: toolCall ? "toolUse" : "stop",
          timestamp: round,
        };
        const stream = createAssistantMessageEventStream();
        queueMicrotask(async () => {
          if (round === 2) {
            // Simulate external/formatter disk modification right as Bash runs.
            await writeFile(filePath, "export const port = 8080;\n", "utf8");
          }
          stream.push({ type: "start", partial: message });
          stream.push({
            type: "done",
            reason: toolCall ? "toolUse" : "stop",
            message,
          });
          stream.end(message);
        });
        return stream;
      };

      (runtime as unknown as { models: { streamSimple: typeof streamSimple } }).models = {
        streamSimple,
      };

      try {
        await runtime.prompt("Check config", "user-1", "turn-1");
        expect(requests).toHaveLength(3);

        // First Read toolResult in request #2 has NO reminder, and remains byte-identical in request #3 (prefix cache preserved!).
        const readResultReq2 = requests[1]!.messages.find(
          (m) => m.role === "toolResult" && m.toolCallId === "read-1",
        );
        const readResultReq3 = requests[2]!.messages.find(
          (m) => m.role === "toolResult" && m.toolCallId === "read-1",
        );
        expect(JSON.stringify(readResultReq2)).not.toContain("<system-reminder>");
        expect(readResultReq3).toEqual(readResultReq2);

        // Second toolResult (bash-2) in request #3 carries the single stale-tag reminder for the model.
        const bashResultReq3 = requests[2]!.messages.find(
          (m) => m.role === "toolResult" && m.toolCallId === "bash-2",
        );
        expect(JSON.stringify(bashResultReq3)).toContain(
          `config.ts (tag ${tagV1} is stale)`,
        );

        // UI `details` payload on the second tool_end remains clean structured host output with no <system-reminder> clutter.
        expect(uiToolEnds).toHaveLength(2);
        expect(uiToolEnds[1]?.details).toEqual({
          matches: ["config.ts"],
          count: 1,
          truncated: false,
        });
        expect(JSON.stringify(uiToolEnds[1]?.details)).not.toContain("<system-reminder>");
      } finally {
        await runtime.dispose();
      }
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});
