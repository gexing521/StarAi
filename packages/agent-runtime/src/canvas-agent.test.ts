import { describe, expect, it } from "vitest";
import { createAssistantMessageEventStream, createFauxCore, fauxAssistantMessage, normalizeContext, type ToolCall } from "@earendil-works/pi-ai";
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
  faux.setResponses([reply, reply, reply]);
  return canvasAgent(provider, turn, { stream: (model, context, options) => {
    expect(context.tools?.map(tool => tool.name)).toEqual(["CanvasInspect", "CanvasApply"]);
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
  it("accepts ordered multi-image edits and rejects malformed reference lists", async () => {
    const turn = { ...snapshot, instruction: "生成一段他俩打架的视频", selection: [],
      nodes: [...snapshot.nodes, { ...snapshot.nodes[0], id: "n2", title: "River" }] };
    const clip = { op: "generate", id: "duel", kind: "video", title: "Duel", prompt: "Sparring", sources: ["n2", "n1"] };
    const propose = (action: typeof clip) => run(fauxAssistantMessage([call([action])], { stopReason: "toolUse" }), turn);
    expect(await propose(clip)).toMatchObject({ actions: [clip] });
    expect(await propose({ ...clip, kind: "image" })).toMatchObject({ actions: [{ sources: clip.sources }] });
    for (const invalid of [{ source: "n1" }, { kind: "music" }, { sources: [] },
      { sources: ["n1", "n1"] }, { sources: ["n1", "../frame.png"] }, { sources: Array.from({ length: 71 }, (_, i) => `n${i}`) }]) {
      await expect(propose({ ...clip, ...invalid })).rejects.toMatchObject({ errorCode: "CANVAS_INVALID_PLAN" });
    }
  });
  it("inspects the board, fixes a dropped character before dispatch and keeps the selected effort", async () => {
    const turn = { ...snapshot, instruction: "生成一段他俩打架的视频", selection: [],
      models: { ...snapshot.models, thinkingLevel: "high" as const },
      nodes: [...snapshot.nodes, { ...snapshot.nodes[0], id: "n2", title: "River" }] };
    const job = { op: "generate", kind: "video", id: "duel", title: "Duel", prompt: "Sparring" };
    const faux = createFauxCore({ api: "openai-responses", provider: provider.id });
    const final = { ...job, sources: ["n1", "n2"] };
    faux.setResponses([
      fauxAssistantMessage([{ type: "toolCall", name: "CanvasInspect", id: "read", arguments: {} }], { stopReason: "toolUse" }),
      fauxAssistantMessage([call([{ ...job, source: "n1" }])], { stopReason: "toolUse" }),
      fauxAssistantMessage([{ ...call([final]), id: "fixed" }], { stopReason: "toolUse" }),
    ]);
    const messages: string[] = [];
    const answer = await canvasAgent({ ...provider, supportsReasoning: true, supportedThinkingLevels: ["high"] }, turn, {
      video: { model: turn.models.video, min_images: 0, max_images: 9, min_seconds: 1, max_seconds: 30, default_seconds: 5,
        max_audio: 3, max_videos: 0, ratios: ["16:9"], resolutions: ["768p"] },
      stream(model, context, options) {
        expect(options?.reasoning).toBe("high");
        messages.push(JSON.stringify(context.messages.at(-1)));
        return faux.streamSimple(model, normalizeContext(context), options);
      },
    });
    expect(answer).toMatchObject({ actions: [final], repaired: true });
    expect(messages).toHaveLength(3);
    expect(messages[1]).toContain("max_images");
    expect(messages[2]).toContain("CANVAS_PAIR_INCOMPLETE");
    expect(messages.join("")).not.toContain(snapshot.projectPath);
  });
  it("discards a broken stream and retries planning once without applying partial calls", async () => {
    const faux = createFauxCore({ api: "openai-responses", provider: provider.id });
    const actions = [{ op: "select", ids: ["n1"] }];
    faux.setResponses([fauxAssistantMessage([call(actions)], { stopReason: "toolUse" })]);
    let attempts = 0;
    const answer = await canvasAgent(provider, snapshot, { maxTransientRetries: 0, stream(model, context, options) {
      if (++attempts > 1) return faux.streamSimple(model, normalizeContext(context), options);
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const message = fauxAssistantMessage([call([{ op: "remove", ids: ["n1"] }])], { stopReason: "error", errorMessage: "upstream dropped" });
        stream.push({ type: "start", partial: { ...message, stopReason: "stop" } });
        stream.push({ type: "error", reason: "error", error: message });
        stream.end(message);
      });
      return stream;
    } });
    expect(attempts).toBe(2);
    expect(answer.actions).toEqual(actions);
  });
  it("stops on a model limit without dropping one input or changing the model", async () => {
    const faux = createFauxCore({ api: "openai-responses", provider: provider.id });
    const job = { op: "generate", id: "duel", kind: "video", title: "Duel", prompt: "Sparring", sources: ["n1", "n2"] };
    faux.setResponses([fauxAssistantMessage([call([job])], { stopReason: "toolUse" })]);
    await expect(canvasAgent(provider, { ...snapshot, nodes: [...snapshot.nodes, { ...snapshot.nodes[0], id: "n2" }] }, {
      video: { model: snapshot.models.video, min_images: 1, max_images: 1, min_seconds: 1, max_seconds: 15, default_seconds: 5,
        max_audio: 0, max_videos: 0, ratios: ["16:9"], resolutions: ["720p"] },
      stream: (model, context, options) => faux.streamSimple(model, normalizeContext(context), options),
    })).rejects.toMatchObject({ errorCode: "CANVAS_VIDEO_IMAGE_COUNT", data: { limits: { max_images: 1 } } });
  });
  it("rejects truncated, unrelated and overprivileged calls", async () => {
    const valid = call([{ op: "remove", ids: ["n1"] }]);
    await expect(run(fauxAssistantMessage([valid], { stopReason: "length" }))).rejects.toThrow();
    await expect(run(fauxAssistantMessage([{ ...valid, name: "Bash" }]))).rejects.toThrow();
    await expect(run(fauxAssistantMessage([call([{ op: "generate", id: "n2", kind: "voice", prompt: "Rain", title: "r", confirm: true }])]))).rejects.toThrow();
  });
  it("forwards attached reference scripts as untrusted data without exposing disk paths", async () => {
    const actions = [{ op: "create", id: "sc1", kind: "shot", title: "Opening", text: "Rain on platform" }];
    const turn = {
      ...snapshot,
      attachments: [{ name: "EP01.md", text: "## Scene 1\nRain on platform" }],
    };
    const faux = createFauxCore({ api: "openai-responses", provider: provider.id });
    faux.setResponses([fauxAssistantMessage([call(actions)], { stopReason: "toolUse" })]);
    const answer = await canvasAgent(provider, turn, {
      stream: (model, context, options) => {
        const serialized = JSON.stringify(context.messages);
        expect(serialized).toContain("EP01.md");
        expect(serialized).toContain("Rain on platform");
        expect(serialized).not.toContain(snapshot.projectPath);
        return faux.streamSimple(model, normalizeContext(context), options);
      },
    });
    expect(answer.actions).toEqual(actions);
  });
});
