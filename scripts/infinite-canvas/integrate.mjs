import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CANVAS_DEFAULT_MODELS, STARAI_STUDIO_IMAGE_MODELS, STUDIO_VOICE_MODELS } from "../../packages/shared/dist/index.js";

// Transform the throwaway pinned checkout, never an installed dependency. Fail on upstream drift.
export async function integrateDesktopModels(root) {
  const src = join(root, "packages/workbench/src");
  async function adapt(file, changes) {
    const path = join(src, file);
    let source = await readFile(path, "utf8");
    for (const [before, after] of changes) {
      if (source.split(before).length !== 2) throw new Error(`Check upstream ${file}: ${before}`);
      source = source.replace(before, () => after);
    }
    await writeFile(path, source);
  }
  const model = (name, capability, scriptId) => ({ name, capability, scriptId });
  const models = [
    model(CANVAS_DEFAULT_MODELS.modelId, "text", "openai-chat-text"),
    ...STARAI_STUDIO_IMAGE_MODELS.map(name => model(name, "image", "openai-image")),
    ...STUDIO_VOICE_MODELS.map(name => model(name, "audio", "openai-chat-audio")),
  ];
  const channel = { id: "starai-desktop", name: "StarAI", baseUrl: "pi-canvas://workbench/starai",
    groups: [{ id: "starai-desktop", name: "StarAI Desktop", apiKey: "", hasApiKey: true, models }] };
  await copyFile(join(import.meta.dirname, "desktop-preferences.ts"), join(src, "lib/desktop-preferences.ts"));
  await adapt("stores/use-config-store.ts", [
    ['import { useMemo }', 'import { desktopChannels, restorePreferences, watchDesktopVideos } from "../lib/desktop-preferences";\nimport { useMemo }'],
    ['channels: [{ id: "default", name: "默认渠道", baseUrl: "", groups: [] }]', `channels: [${JSON.stringify(channel)}]`],
    ['quality: "auto"', 'quality: "xhigh"'],
    ['partialize: (state) => ({ config:', 'partialize: (state) => ({ desktopQualityDefault: true, config:'],
    ['...(persisted as Pick<ConfigStore, "config"> | undefined)?.config', '...restorePreferences(persisted)'],
    ['void importChannelFromUrl();', `watchDesktopVideos(${JSON.stringify(CANVAS_DEFAULT_MODELS.video)}, () => {
        useConfigStore.setState(({ config }) => ({ config: withChannels(config, config.channels) }));
    });
    void importChannelFromUrl();`],
    ['const next: AiConfig = {', 'channels = desktopChannels(channels, defaultConfig.channels[0]);\n    const next: AiConfig = {'],
    ['canvasImageCount: "3"', 'canvasImageCount: "1"'],
    ['size: "1:1"', 'size: "16:9", imageScale: "2k"'],
    ['reasoningEffort: "auto"', 'reasoningEffort: "high"'],
  ]);
  // The desktop account is managed in StarAI, not by the guest's API-key editor.
  await adapt("components/layout/config-channels.tsx", [
    ['{selectedChannel ? <div className="settings-network', '{selectedChannel?.id === "starai-desktop" ? <div className="p-4 text-sm">StarAI · 使用桌面端登录的账号，无需填写密钥。参考配音请连接一张图片或一至六段录音。</div> : selectedChannel ? <div className="settings-network'],
    ['{selectedChannel ? <FadeContent', '{selectedChannel?.id === "starai-desktop" ? <div className="space-y-3 p-5 text-sm">{selectedChannel.groups[0]?.models.map(model => <div key={model.name}>{model.name}</div>)}</div> : selectedChannel ? <FadeContent'],
    ['const deleteGroup = (channel: ModelChannel, id: string) => {', 'const deleteGroup = (channel: ModelChannel, id: string) => { if (channel.id === "starai-desktop") return;'],
    ['const addGroup = (channel: ModelChannel) => {', 'const addGroup = (channel: ModelChannel) => { if (channel.id === "starai-desktop") return;'],
  ]);
  // Preserve explicit coordinates. Defer automatic placement until the editor
  // has resolved the real node size and applied preceding edits in this batch.
  await copyFile(join(import.meta.dirname, "agent-layout.ts"), join(src, "lib/canvas/agent-layout.ts"));
  await adapt("lib/agent/canvas-tools.ts", [
    ['import { buildCanvasToolRequest }', 'import { appendOrigin, rowGap } from "../canvas/agent-layout";\nimport { buildCanvasToolRequest }'],
    ['const request = buildCanvasToolRequest(name, args, snapshot, nanoid);',
      `const inputArgs = name === "canvas_create_text_nodes"
        ? { ...appendOrigin(snapshot.nodes), direction: "row", gap: rowGap, ...args } : args;
    const request = buildCanvasToolRequest(name, inputArgs, snapshot, nanoid);`],
    ['const ops = request.input.ops as CanvasAgentOp[];',
      `const ops = request.input.ops as CanvasAgentOp[];
    if (name === "canvas_create_generation_flow" && args.x === undefined && args.y === undefined && ops[0]?.type === "add_node") {
        delete ops[0].position;
    }`],
  ]);
  await adapt("lib/agent/agent-site-tools.ts", [
    ['position: { x: input.x as number | undefined ?? nextCanvasX(current.snapshot), y: input.y as number | undefined ?? 0 }',
      'position: input.x === undefined && input.y === undefined ? undefined : { x: input.x as number | undefined ?? nextCanvasX(current.snapshot), y: input.y as number | undefined ?? 0 }'],
  ]);
  await adapt("lib/canvas/canvas-agent-ops.ts", [
    ['import { getNodeSpec }', 'import { placeAgentNode } from "./agent-layout";\nimport { getNodeSpec }'],
    ['const documentOps: CanvasDocumentOp[] = [];', `const documentOps: CanvasDocumentOp[] = [];
    const links = ops.filter(op => op.type === "connect_nodes");`],
    ['if (node.type !== CanvasNodeType.Group) avoidOverlap(node, graph.nodes);',
      `if (!op.position && op.x === undefined && op.y === undefined && !node.metadata?.groupId) {
                node.position = placeAgentNode(node, graph.nodes, links);
            } else if (node.type !== CanvasNodeType.Group) avoidOverlap(node, graph.nodes);`],
  ]);
  // The guest attaches one ephemeral receipt per node to the MCP result.
  // Only the Host-admitted invocation in main can redeem its slots.
  await copyFile(join(import.meta.dirname, "desktop-runs.ts"), join(src, "lib/canvas/desktop-runs.ts"));
  await adapt("lib/canvas/canvas-agent-ops.ts", [
    ['import { canvasApply, nodeGenerate }', 'import { receipts } from "./desktop-runs";\nimport { canvasApply, nodeGenerate }'],
    ['for (const operation of prepared.generations) void executeCommand(nodeGenerate, operation, { scope, session, signal, source: { kind: "agent" } }).catch((error) => console.error("[canvas] generation command", error));',
      `const runs = prepared.generations.map(({ nodeId, mode: kind }) => ({
            id: crypto.randomUUID(), nodeId, kind, slots: [] as string[],
        }));
        receipts.set(ops, runs);
        for (const [index, operation] of prepared.generations.entries()) {
            const desktopRun = runs[index];
            const runScope = { ...scope, desktopRun };
            void executeCommand(nodeGenerate, operation, { scope: runScope, session, signal, source: { kind: "agent" } })
                .catch((error) => console.error("[canvas] generation command", error))
                .finally(() => window.parent.postMessage({ type: "starai:settled", id: desktopRun.id }, "*"));
        }`],
  ]);
  await adapt("lib/agent/canvas-tools.ts", [
    ['import { nanoid }', 'import { receipts } from "../canvas/desktop-runs";\nimport { nanoid }'],
    ['return summarizeCanvasChanges(snapshot, next, ops);', `const desktopRuns = receipts.get(ops);
    const summary = summarizeCanvasChanges(snapshot, next, ops);
    return desktopRuns?.length ? { ...summary, desktopRuns: desktopRuns.map(run => ({
        ...run, slots: run.slots.length ? run.slots : [""],
    })) } : summary;`],
  ]);
  await adapt("pages/canvas/use-canvas-tasks.ts", [
    ['if (!models.tasks) return { signal };', 'if (!models.tasks) { bindDesktopSlot(owner, signal, slotId); return { signal }; }'],
    ['import { useEffect, useRef', 'import { bindDesktopSlot } from "@workbench/lib/canvas/desktop-runs";\nimport { useEffect, useRef'],
  ]);
  const bindRun = node => `bindDesktopRun(commandContext.scope, controller.signal, () => stopGenerationByRunningId(${node}, new Set([controller])));`;
  const stopHandlers = ["node", "item"].map(arg => {
    const check = `if (webVideoSubmissionId) {
                    const stillPendingSubmission =
                        session.getSnapshot().nodes.find((${arg})`;
    return [check, 'if (controller.signal.reason?.message === "task-stop") return;\n                ' + check];
  });
  await adapt("pages/canvas/hooks/use-node-generation.ts", [
    ['import { bindHostActions }', 'import { bindDesktopRun } from "@workbench/lib/canvas/desktop-runs";\nimport { bindHostActions }'],
    ['new AbortController(), context.signal);', 'new AbortController(), context.signal);\n                ' + bindRun("nodeId")],
    ['sourceResource.signal]) : generationContext.signal);', 'sourceResource.signal]) : generationContext.signal);\n            ' + bindRun("nodeId")],
    ['new AbortController(), context?.signal);', 'new AbortController(), context?.signal);\n            ' + bindRun("node.id")],
    ...stopHandlers,
  ]);
  await copyFile(join(import.meta.dirname, "starai-adapter.js"), join(src, "services/api/models/starai-adapter.js"));
  await adapt("services/api/models/browser.ts", [
    ['import { network }', 'import { withStarAi } from "./starai-adapter";\nimport { network }'],
    ['return observeModels({', 'return observeModels(withStarAi({'],
    ['    });\n}', '    }));\n}'],
  ]);
  // Upstream audio drops the generation context. Preserve references for the reference-voice route.
  await adapt("pages/canvas/hooks/use-node-generation.ts", [
    ['config: AiConfig, prompt: string, signal: AbortSignal, onAccepted: () => void) => {', 'config: AiConfig, prompt: string, signal: AbortSignal, onAccepted: () => void, context?: ReturnType<typeof buildNodeGenerationContext> | null) => {'],
    ['requestAudioGeneration(config, prompt, options)', 'requestAudioGeneration(config, prompt, options, context)'],
    ['completeAudioNodeTask(rootId, nodeId, generationConfig, effectivePrompt, controller.signal, () => { resultAccepted = true; })', 'completeAudioNodeTask(rootId, nodeId, generationConfig, effectivePrompt, controller.signal, () => { resultAccepted = true; }, generationContext)'],
    ['completeAudioNodeTask(node.id, node.id, generationConfig, prompt, controller.signal, () => { resultAccepted = true; })', 'completeAudioNodeTask(node.id, node.id, generationConfig, prompt, controller.signal, () => { resultAccepted = true; }, context)'],
  ]);
  await adapt("services/api/audio.ts", [
    ['options?: ModelRequestOptions)', 'options?: ModelRequestOptions, context?: import("@workbench/components/canvas/canvas-node-generation").NodeGenerationContext | null)'],
    ['call: requestConfig, prompt,', 'call: requestConfig, prompt, ...(requestConfig.groupId === "starai-desktop" && { images: context?.referenceImages, audios: context?.referenceAudios }),'],
  ]);
}
