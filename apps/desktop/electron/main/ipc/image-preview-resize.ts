import { nativeImage } from "electron";
import type { FsImageDataUrlResult } from "@pi-desktop/shared";
import {
  clearImagePreviewResizeCacheForTest,
  downscaleImageDataUrlWithFactory,
  normalizePreviewMaxEdge,
  pngHasTransparency,
} from "./image-preview-resize-core";

export { clearImagePreviewResizeCacheForTest, normalizePreviewMaxEdge, pngHasTransparency };

export function downscaleImageDataUrl(
  result: FsImageDataUrlResult,
  requestedMaxEdge?: number,
): FsImageDataUrlResult {
  return downscaleImageDataUrlWithFactory(result, requestedMaxEdge, nativeImage);
}
