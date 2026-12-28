import { describe, expect, it, vi } from "vitest";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Context,
  type ToolCall,
} from "@earendil-works/pi-ai";
import {
  DesktopAgentRuntime,
  isAgentProgressOnlyAssistantTurn,
  isProgressOnlyAssistantTurn,
} from "./runtime";
import { systemPromptContent } from "./system-transcript.js";

describe("isProgressOnlyAssistantTurn", () => {
  it("detects forward-looking text without tool calls", () => {
    expect(
      isProgressOnlyAssistantTurn({
        role: "assistant",
        content: [{ type: "text", text: "Staged YAML complete. Writing Owner Note now." }],
      }),
    ).toBe(true);
    expect(
      isProgressOnlyAssistantTurn({
        role: "assistant",
        content: "Writing the remaining note.",
      }),
    ).toBe(true);
  });

  it("does not flag tool-call turns", () => {
    expect(
      isProgressOnlyAssistantTurn({
        role: "assistant",
        content: [
          { type: "text", text: "Reading file" },
          { type: "toolCall", name: "Read", id: "t1" },
        ],
      }),
    ).toBe(false);
  });

  it("does not flag ordinary final reports", () => {
    expect(
      isProgressOnlyAssistantTurn({
        role: "assistant",
        content: [{ type: "text", text: "Implemented the approved plan." }],
      }),
    ).toBe(false);
    expect(
      isProgressOnlyAssistantTurn({
        role: "assistant",
        content: [{ type: "text", text: "All acceptance criteria are met; tests passed." }],
      }),
    ).toBe(false);
  });

  it("does not flag empty or thinking-only shapes", () => {
    expect(isProgressOnlyAssistantTurn({ role: "assistant", content: [] })).toBe(false);
    expect(
      isProgressOnlyAssistantTurn({
        role: "assistant",
        content: [{ type: "text", text: "   " }],
      }),
    ).toBe(false);
    expect(isProgressOnlyAssistantTurn(undefined)).toBe(false);
  });
});

describe("isAgentProgressOnlyAssistantTurn", () => {
  const signed = (text: string, phase: "commentary" | "final_answer") => ({
    type: "text" as const,
    text,
    textSignature: JSON.stringify({ v: 1, id: `msg_${phase}`, phase }),
  });

  it("always detects Responses commentary-only output even before any tool call", () => {
    expect(
      isAgentProgressOnlyAssistantTurn(
        { role: "assistant", content: [signed("我把这句话画成一幕滑稽的空中旅行。", "commentary")] },
        false,
      ),
    ).toBe(true);
    expect(
      isAgentProgressOnlyAssistantTurn(
        {
          role: "assistant",
          content: [
            signed("Checking files", "commentary"),
            signed("Done.", "final_answer"),
          ],
        },
        true,
      ),
    ).toBe(false);
  });

  it("detects concise mid-turn Chinese and English progress narration after tool use", () => {
    for (const text of [
      "已找到桌面项目目录，我会检查它的远程配置和发布脚本。",
      "已核对三个平台的安装包和官方下载页。接下来保留发布检查要求的版本标记。",
      "我会用构思和前端设计技能确定画面，再用 SVG 做成可直接打开的 HTML。",
      "I'll now write the HTML file with the SVG.",
      "Next, I'll update README.md.",
    ]) {
      expect(
        isAgentProgressOnlyAssistantTurn({ role: "assistant", content: [{ type: "text", text }] }, true),
        text,
      ).toBe(true);
      expect(
        isAgentProgressOnlyAssistantTurn({ role: "assistant", content: [{ type: "text", text }] }, false),
        `no tools yet: ${text}`,
      ).toBe(false);
    }
  });

  it("does not flag ordinary explanations, checklist updates, questions, handoffs, or structured reports", () => {
    for (const text of [
      "Checklist updated.",
      "The test is still failing because of a missing import.",
      "Reading the config shows port 3000.",
      "接下来如果你需要，我可以帮你继续修改。",
      "接下来要我帮你修改吗？",
      "Let me know if you want me to update the file.",
      "Should I proceed with writing the HTML?",
      "这个项目采用 Electron + React 架构。",
      "已完成修改。下面来看看改动内容：\n- 修改了 a.ts",
      "这个新版配置会按字母顺序排序。",
      "已完成部署。下一步继续观察线上日志即可。",
      "已修复完成。现在检查一下结果：测试全部通过。",
      "Done. Now updating the README is optional.",
      "```html\n<svg></svg>\n```",
      "## Summary\nNext, I will leave this note.",
    ]) {
      expect(
        isAgentProgressOnlyAssistantTurn({ role: "assistant", content: [{ type: "text", text }] }, true),
        text,
      ).toBe(false);
    }
  });

  it.each(["progress", "missing", "repeated", "explanation", "read-only"])("bounds Agent recovery: %s", async scenario => {
    const ended: { content: string; status?: string }[] = [];
    const fake = scenario === "read-only" ? "[report](sandbox:/mnt/data/report.csv)"
      : "[page.html](qw-file://workspace/artifacts/.versions/page_001.html)";
    const requests: Context[] = [];
    const runtime = new DesktopAgentRuntime({
      host: {
        call: vi.fn(async (method: string) =>
          method === "tools.fileBatchCapabilities"
            ? { version: 1, supported: false }
            : method === "tools.execute"
              ? { ok: true, content: "existing content" }
              : undefined,
        ) as never,
      },
      sessionId: "agent-progress-session",
      mode: "agent",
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
      commandShell: { id: "bash", label: "Bash", dialect: "posix", available: true, isDefault: true },
      thinkingLevel: "off",
      onEvent: ({ event }) => { if (event.type === "message_end") ended.push(event.message); },
    });

    let round = 0;
    const streamSimple = (_model: unknown, context: Context) => {
      requests.push({ ...context, messages: [...context.messages] });
      round += 1;
      const toolCall: ToolCall | undefined = (scenario === "progress" || scenario === "read-only") && round === 1
        ? { type: "toolCall", id: "read-1", name: "Read", arguments: { path: "README.md" } }
        : scenario === "missing" && round === 2
          ? { type: "toolCall", id: "write-1", name: "Write", arguments: { path: "page.html", content: "<html></html>" } }
          : undefined;
      const text = scenario === "progress"
        ? round === 2 ? "已读取 README，接下来我会按实际功能重写首页内容。" : "已更新 README.md。"
        : round === 3 ? scenario === "read-only" ? "Cannot create the requested file." : "[page.html](/workspace/page.html)" : fake;
      const message: AssistantMessage = {
        role: "assistant",
        api: "openai-completions",
        provider: "local",
        model: "local-model",
        content: toolCall ? [toolCall] : [{ type: "text", text }],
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
      queueMicrotask(() => {
        stream.push({ type: "start", partial: message });
        stream.push({ type: "done", reason: toolCall ? "toolUse" : "stop", message });
        stream.end(message);
      });
      return stream;
    };
    (runtime as unknown as { models: { streamSimple: typeof streamSimple } }).models = { streamSimple };

    try {
      const prompt = scenario === "progress" ? "帮我优化 README" : scenario === "explanation"
        ? "Explain this example link" : scenario === "read-only" ? "Export the results to CSV" : "创建一个html，使用SVG生成，不要使用任何skill";
      await runtime.prompt(prompt, "user-agent-progress", "turn-agent-progress");
      expect(round).toBe(scenario === "explanation" ? 1 : scenario === "repeated" ? 2 : 3);
      if (scenario === "explanation") return;
      const retry = requests[scenario === "progress" || scenario === "read-only" ? 2 : 1];
      const expectedMarker = scenario === "progress" ? "<progress_only_recovery>" : "<file_delivery_recovery>";
      const system = retry.systemPrompt || systemPromptContent(retry.messages);
      // Cache hygiene: recovery nudges ride at the request tail rather than mutating the leading system prompt.
      expect(system).not.toContain(expectedMarker);
      expect(JSON.stringify(retry.messages.at(-1))).toContain(expectedMarker);
      if (scenario === "missing") {
        expect(ended.at(-1)?.content).toContain("/workspace/page.html");
        expect(ended.some(m => m.content.includes("qw-file:"))).toBe(false);
        expect(requests[2].messages.some(m => m.role === "toolResult" && m.toolName === "Write" && !m.isError)).toBe(true);
      }
      if (scenario === "repeated") {
        expect(ended.at(-1)?.status).toBe("error");
        expect(ended.at(-1)?.content).not.toContain("qw-file:");
      }
    } finally {
      await runtime.dispose();
    }
  });

  it("does not trigger progress-only continuation after a graceful stop request", async () => {
    const runtime = new DesktopAgentRuntime({
      host: {
        call: vi.fn(async (method: string) =>
          method === "tools.fileBatchCapabilities"
            ? { version: 1, supported: false }
            : method === "tools.execute"
              ? { ok: true, content: "existing content" }
              : undefined,
        ) as never,
      },
      sessionId: "agent-graceful-stop-session",
      mode: "agent",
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
      commandShell: { id: "bash", label: "Bash", dialect: "posix", available: true, isDefault: true },
      thinkingLevel: "off",
      onEvent: () => undefined,
    });

    let round = 0;
    const streamSimple = () => {
      round += 1;
      const toolCall: ToolCall | undefined =
        round === 1
          ? { type: "toolCall", id: "read-1", name: "Read", arguments: { path: "README.md" } }
          : undefined;
      if (round === 2) {
        (runtime as unknown as { gracefulStopRequested: boolean }).gracefulStopRequested = true;
      }
      const message: AssistantMessage = {
        role: "assistant",
        api: "openai-completions",
        provider: "local",
        model: "local-model",
        content: toolCall
          ? [toolCall]
          : [{ type: "text", text: "已读取 README，接下来我会按实际功能重写首页内容。" }],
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
      queueMicrotask(() => {
        stream.push({ type: "start", partial: message });
        stream.push({ type: "done", reason: toolCall ? "toolUse" : "stop", message });
        stream.end(message);
      });
      return stream;
    };
    (runtime as unknown as { models: { streamSimple: typeof streamSimple } }).models = { streamSimple };

    try {
      await runtime.prompt("帮我优化 README", "user-graceful-stop", "turn-graceful-stop");
      expect(round).toBe(2);
    } finally {
      await runtime.dispose();
    }
  });
});
