import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Modify only the disposable pinned workbench checkout.
export async function installCancellation(root) {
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
  await copyFile(join(import.meta.dirname, "cancel-generation.tsx"), join(src, "components/canvas/cancel-generation.tsx"));
  await copyFile(join(import.meta.dirname, "cancel-state.ts"), join(src, "lib/canvas/cancel-state.ts"));
  // One fixed-size button per active node, even when CanvasNode is virtualized.
  await adapt("pages/canvas/project.tsx", [
    ['import { CanvasNode }', 'import { GenerationControls } from "@workbench/components/canvas/cancel-generation";\nimport { CanvasNode }'],
    ['</InfiniteCanvas>', `</InfiniteCanvas>
                <GenerationControls nodes={nodes} viewport={viewport} size={size} theme={theme}
                    isGenerating={isGenerating} commandOptions={commandOptions} />`],
  ]);
  const phase = '<GenerationPhase nodeId={node.id} />';
  const phaseImport = 'import { GenerationPhase } from "@workbench/components/canvas/cancel-generation";\n';
  const copyButton = ['import { CopyErrorButton }', phaseImport + 'import { CopyErrorButton }'];
  const loadingLabel = ['>生成中</span>\n', '>' + phase + '</span>\n'];
  await adapt("components/canvas/nodes/media.tsx", [copyButton, loadingLabel]);
  await adapt("components/canvas/nodes/image.tsx", [
    copyButton, loadingLabel,
    ['<ImageSlotStatus image={primaryImage}', '<ImageSlotStatus nodeId={node.id} image={primaryImage}'],
    ['<ImageSlotStatus image={image}', '<ImageSlotStatus nodeId={node.id} image={image}'],
    ['function ImageSlotStatus({ image }: { image?: ImageSlot })', 'function ImageSlotStatus({ image, nodeId }: { image?: ImageSlot; nodeId: string })'],
    ['>生成中</span> : null}', '><GenerationPhase nodeId={nodeId} /></span> : null}'],
  ]);
  await adapt("components/canvas/canvas-node-prompt-panel.tsx", [
    ['import { hostActions }', phaseImport + 'import { hostActions }'],
    ['const { node, isGenerating: isRunning } = ctx;', `const { node, isGenerating: isRunning } = ctx;
    const mediaRunning = isRunning && (mode === "image" || mode === "video");`],
    ['variant={isRunning ? "destructive" : "default"}', 'variant={isRunning && !mediaRunning ? "destructive" : "default"}'],
    ['disabled={!isRunning && !prompt && !canUseReferences}', 'disabled={mediaRunning || (!isRunning && !prompt && !canUseReferences)}'],
    ['onClick={() => (isRunning ? void ctx.commands.execute(nodeStop, { nodeId: node.id, confirm: true }',
      'onClick={mediaRunning ? undefined : () => (isRunning ? void ctx.commands.execute(nodeStop, { nodeId: node.id }'],
    ['aria-label={(isRunning ? "停止生成" : "生成")}', 'aria-label={mediaRunning ? undefined : isRunning ? "停止生成" : "生成"}'],
    ['{isRunning ? (', '{mediaRunning ? <><LoaderCircle className="size-4 animate-spin" />' + phase + '</> : isRunning ? ('],
  ]);
  await adapt("pages/canvas/hooks/use-node-generation.ts", [
    ['import { useConfigStore, useEffectiveConfig,', 'import { findGroupModel, useConfigStore, useEffectiveConfig,'],
    ['import { computeMediaSize,', 'import { cancelledMedia, previousImages, withdrawalSeconds } from "@workbench/lib/canvas/cancel-state";\nimport { computeMediaSize,'],
    // Stop commands are only valid before media leaves the editor. A second
    // generation on an active node would replace its owner and lose delivery.
    ['enabled: ({ nodeId }) => [...generationRequestsRef.current.values()].some((request) =>',
      `enabled: ({ nodeId }, context) => {
                const node = getNode(nodeId, context);
                if (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video) return withdrawalSeconds(nodeId) > 0;
                return [...generationRequestsRef.current.values()].some((request) =>`],
    ['request.runningNodeId].includes(nodeId)), run: async ({ nodeId, confirm }, context) => {',
      'request.runningNodeId].includes(nodeId)); }, run: async ({ nodeId, confirm }, context) => {'],
    ['getNode(nodeId, context);\n                if (confirm) await confirmNodeStop', `const type = getNode(nodeId, context).type;
                const media = type === CanvasNodeType.Image || type === CanvasNodeType.Video;
                if (media && !withdrawalSeconds(nodeId)) return;
                if (!media && confirm) await confirmNodeStop`],
    ['enabled: ({ nodeId }, context) => getNode(nodeId, context).type !== CanvasNodeType.Group, run: async ({ nodeId, mode, prompt }, context) => {',
      `enabled: ({ nodeId, mode }, context) => getNode(nodeId, context).type !== CanvasNodeType.Group &&
                !((mode === "image" || mode === "video") && generationRequestsRef.current.has(nodeId)), run: async ({ nodeId, mode, prompt }, context) => {`],
    ['const imageIds = Array.from({ length: count }, () => nanoid());',
      `if (target.metadata?.images?.length) previousImages.set(controller, target.metadata);
                    const imageIds = Array.from({ length: count }, () => nanoid());`],
    ['const controller = startGenerationRequest(node.id, node.id, node.id, new AbortController(), context?.signal);',
      `const controller = startGenerationRequest(node.id, node.id, node.id, new AbortController(), context?.signal);
            if (imageId && savedImageMetadata?.images?.length) previousImages.set(controller, savedImageMetadata);`],
    ['let historyChanged = false;',
      `const previous = new Map(Array.from(generationRequestsRef.current, ([id, request]) => [id, previousImages.get(request.controller)] as const));
        let historyChanged = false;`],
    ['if (!ids.has(node.id) || node.metadata?.tasks?.length || node.metadata?.status !== NODE_STATUS_LOADING) return node;',
      `if (!ids.has(node.id) || node.metadata?.tasks?.length || node.metadata?.status !== NODE_STATUS_LOADING) return node;
                    if (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video) return cancelledMedia(node, previous.get(node.id));`],
    // StarAI returns video bytes directly. There is no guest-side remote task ID
    // to recover, and resetting a provisional ID would turn a stop into an error.
    ['mode === "video" && !models.tasks ? crypto.randomUUID()', 'mode === "video" && !models.tasks && findGroupModel(generationConfig, generationConfig.model)?.group.id !== "starai-desktop" ? crypto.randomUUID()'],
    ['node.type === CanvasNodeType.Video && !models.tasks ? crypto.randomUUID()', 'node.type === CanvasNodeType.Video && !models.tasks && findGroupModel(generationConfig, generationConfig.model)?.group.id !== "starai-desktop" ? crypto.randomUUID()'],
  ]);
  await adapt("lib/agent/agent-site-tools.ts", [
    ['const status = normalizeCanvasGenerationStatus(node.metadata?.status);',
      `const status = withdrawalSeconds(node.id) ? "queued" : node.metadata?.status === "idle" && node.metadata.staraiCancelled === true
                ? "cancelled" : normalizeCanvasGenerationStatus(node.metadata?.status);`],
    ['import { useAssetStore, flushAssetWrites,', 'import { withdrawalSeconds } from "@workbench/lib/canvas/cancel-state";\nimport { useAssetStore, flushAssetWrites,'],
    ['status !== "running" && status !== "failed" && !metadata.generationType',
      'status !== "running" && status !== "failed" && status !== "cancelled" && status !== "queued" && !metadata.generationType'],
  ]);
}
