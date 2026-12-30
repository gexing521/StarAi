import type { CanvasNodeData, CanvasNodeMetadata } from "@infinite-canvas/shared/canvas/schema/canvas";

// A rerun replaces the visible image slots before the first result arrives.
export const previousImages = new WeakMap<AbortController, CanvasNodeMetadata>();

export function cancelledMedia(node: CanvasNodeData, previous?: CanvasNodeMetadata): CanvasNodeData {
  const metadata: CanvasNodeMetadata = {
    ...node.metadata, status: "idle", staraiCancelled: true, errorDetails: undefined,
  };
  if (node.type === "image") {
    const completed = metadata.images?.filter(image => image.status === "success") ?? [];
    const prior = previous?.images?.filter(image => image.status === "success") ?? [];
    // A retry keeps sibling IDs. Reuse the old slot order and never duplicate
    // successful siblings. A fresh batch has distinct IDs and comes first.
    const priorIds = new Set(prior.map(image => image.id));
    const images = [...completed.filter(image => !priorIds.has(image.id)), ...prior];
    metadata.images = images.length ? images : undefined;
    const primary = metadata.primaryImageId ?? previous?.primaryImageId;
    metadata.primaryImageId = images.find(image => image.id === primary)?.id ?? images[0]?.id;
  }
  return { ...node, metadata };
}
