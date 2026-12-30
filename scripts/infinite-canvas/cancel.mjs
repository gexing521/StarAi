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
  await adapt("components/canvas/canvas-node-prompt-panel.tsx", [
    ['nodeStop, { nodeId: node.id, confirm: true }', 'nodeStop, { nodeId: node.id }'],
  ]);
  await adapt("pages/canvas/hooks/use-node-generation.ts", [
    ['import { useConfigStore, useEffectiveConfig,', 'import { findGroupModel, useConfigStore, useEffectiveConfig,'],
    ['import { computeMediaSize,', 'import { cancelledMedia, previousImages } from "@workbench/lib/canvas/cancel-state";\nimport { computeMediaSize,'],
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
      'const status = node.metadata?.status === "idle" && node.metadata.staraiCancelled === true ? "cancelled" : normalizeCanvasGenerationStatus(node.metadata?.status);'],
    ['status !== "running" && status !== "failed" && !metadata.generationType',
      'status !== "running" && status !== "failed" && status !== "cancelled" && !metadata.generationType'],
  ]);
}
