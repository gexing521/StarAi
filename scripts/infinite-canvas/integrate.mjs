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
    model(CANVAS_DEFAULT_MODELS.video, "video", "openai-video"),
    ...STUDIO_VOICE_MODELS.map(name => model(name, "audio", "openai-chat-audio")),
  ];
  const channel = { id: "starai-desktop", name: "StarAI", baseUrl: "pi-canvas://workbench/starai",
    groups: [{ id: "starai-desktop", name: "StarAI Desktop", apiKey: "", hasApiKey: true, models }] };
  await adapt("stores/use-config-store.ts", [
    ['channels: [{ id: "default", name: "默认渠道", baseUrl: "", groups: [] }]', `channels: [${JSON.stringify(channel)}]`],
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
