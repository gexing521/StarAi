import { describe, expect, it } from "vitest";
import { createFauxCore, fauxAssistantMessage, normalizeContext, type ToolCall } from "@earendil-works/pi-ai";
import { CANVAS_DEFAULT_MODELS } from "@pi-desktop/shared";
import { canvasAgent } from "./canvas-agent.js";

const provider = { id: "fixture", name: "Fixture", modelId: "fixture-model", apiStyle: "responses", baseUrl: "https://example.invalid/v1",
  apiKey: "", authKind: "none", supportsReasoning: false, supportedThinkingLevels: [] };
const snapshot = { sessionId: "s", projectPath: "/not-model-context", requestId: "turn1", instruction: "Make this a film", ratio: "16:9",
  models: { ...CANVAS_DEFAULT_MODELS, providerId: provider.id }, selection: ["n1"], history: [{ user: "Sky", reply: "A wide shot" }],
  nodes: [{ id: "n1", kind: "image" as const, title: "Sky", x: 40, y: 0, status: "ready" as const }], edges: [] };
function call(actions: ToolCall["arguments"][string]): ToolCall { return { type: "toolCall", id: "tool1", name: "CanvasApply", arguments: { actions } }; }
function run(reply: ReturnType<typeof fauxAssistantMessage>, turn = snapshot) {
  const faux = createFauxCore({ api: "openai-responses", provider: provider.id });
  faux.setResponses([reply]);
  return canvasAgent(provider, turn, { stream: (model, context, options) => {
    expect(context.tools?.map(tool => tool.name)).toEqual(["CanvasApply"]);
    const content = JSON.stringify(context.messages);
    expect(content).toContain("A wide shot");
    expect(content).toContain("Sky");
    expect(content).not.toContain(snapshot.projectPath);
    return faux.streamSimple(model, normalizeContext(context), options);
  } });
}

describe("canvas agent", () => {
  it("never treats ordinary text or quoted actions as commands", async () => {
    const text = 'Consider {"op":"generate"} later.';
    expect(await run(fauxAssistantMessage([{ type: "text", text }]))).toMatchObject({ reply: text, actions: [] });
  });
  it("reads a selected image and requests a linked clip, not a chat attachment", async () => {
    const actions = [{ op: "generate", id: "n2", kind: "video", title: "Rain", source: "n1", prompt: "Slow push", seconds: 5 }];
    expect(await run(fauxAssistantMessage([call(actions)], { stopReason: "toolUse" }))).toMatchObject({ actions });
  });
  it("accepts one ordered multi-image video and rejects mixed or non-video reference lists", async () => {
    const turn = { ...snapshot, instruction: "生成一段他俩打架的视频", selection: [],
      nodes: [...snapshot.nodes, { ...snapshot.nodes[0], id: "n2", title: "River" }] };
    const clip = { op: "generate", id: "duel", kind: "video", title: "Duel", prompt: "Sparring", sources: ["n2", "n1"] };
    const propose = (action: typeof clip) => run(fauxAssistantMessage([call([action])], { stopReason: "toolUse" }), turn);
    expect(await propose(clip)).toMatchObject({ actions: [clip] });
    for (const invalid of [{ source: "n1" }, { kind: "image" }, { kind: "voice" }, { sources: [] },
      { sources: ["n1", "n1"] }, { sources: ["n1", "../frame.png"] }, { sources: Array.from({ length: 51 }, (_, i) => `n${i}`) }]) {
      await expect(propose({ ...clip, ...invalid })).rejects.toMatchObject({ errorCode: "CANVAS_INVALID_PLAN" });
    }
  });
  it("rejects truncated, unrelated and overprivileged calls", async () => {
    const valid = call([{ op: "remove", ids: ["n1"] }]);
    await expect(run(fauxAssistantMessage([valid], { stopReason: "length" }))).rejects.toThrow();
    await expect(run(fauxAssistantMessage([{ ...valid, name: "Bash" }]))).rejects.toThrow();
    await expect(run(fauxAssistantMessage([call([{ op: "generate", id: "n2", kind: "voice", prompt: "Rain", title: "r", confirm: true }])]))).rejects.toThrow();
  });
});
