import { createHash } from "node:crypto";
import type { FsImageDataUrlResult } from "@pi-desktop/shared";

const MIN_MAX_EDGE = 64;
const MAX_MAX_EDGE = 2048;
const JPEG_QUALITY = 84;
const PREVIEW_CACHE_MAX_ENTRIES = 240;
const PREVIEW_CACHE_MAX_BYTES = 16 * 1024 * 1024;

export type NativeImageInstance = {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  resize(options: { width?: number; height?: number; quality?: "good" | "better" | "best" }): NativeImageInstance;
  toPNG(): Buffer;
  toJPEG(quality: number): Buffer;
};

export type NativeImageFactory = {
  createFromBuffer(buffer: Buffer): NativeImageInstance;
};

type CachedPreview = {
  dataUrl: string;
  size: number;
  width: number;
  height: number;
  downscaled: boolean;
  sourceMime: string;
};

const previewCache = new Map<string, CachedPreview>();
let previewCacheBytes = 0;

function rememberPreview(key: string, entry: CachedPreview): void {
  const existing = previewCache.get(key);
  if (existing) {
    previewCacheBytes -= existing.dataUrl.length;
    previewCache.delete(key);
  }
  previewCacheBytes += entry.dataUrl.length;
  previewCache.set(key, entry);
  while (
    previewCache.size > PREVIEW_CACHE_MAX_ENTRIES ||
    previewCacheBytes > PREVIEW_CACHE_MAX_BYTES
  ) {
    const oldest = previewCache.keys().next().value;
    if (oldest === undefined) break;
    const removed = previewCache.get(oldest);
    if (removed) previewCacheBytes -= removed.dataUrl.length;
    previewCache.delete(oldest);
  }
}

/**
 * Inspect PNG header + chunks to detect alpha channels (color types 4 or 6) or
 * palette transparency (`tRNS`). Opaque PNGs can safely downscale to JPEG for
 * dramatically smaller IPC and GPU footprints while transparent PNGs stay PNG.
 */
export function pngHasTransparency(buffer: Buffer): boolean {
  if (buffer.length < 26) return false;
  if (
    buffer[0] !== 0x89 ||
    buffer[1] !== 0x50 ||
    buffer[2] !== 0x4e ||
    buffer[3] !== 0x47
  ) {
    return false;
  }
  const colorType = buffer[25];
  if (colorType === 4 || colorType === 6) return true;
  if (colorType !== 3) return false;
  let offset = 8;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    if (type === "tRNS") return true;
    if (type === "IDAT" || type === "IEND") return false;
    const next = offset + 12 + length;
    if (next <= offset) return false;
    offset = next;
  }
  return false;
}

const DATA_URL_RE = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i;

export function normalizePreviewMaxEdge(maxEdge: unknown): number | undefined {
  if (typeof maxEdge !== "number" || !Number.isFinite(maxEdge) || maxEdge <= 0) {
    return undefined;
  }
  return Math.min(MAX_MAX_EDGE, Math.max(MIN_MAX_EDGE, Math.round(maxEdge)));
}

export function downscaleImageDataUrlWithFactory(
  result: FsImageDataUrlResult,
  requestedMaxEdge: number | undefined,
  factory: NativeImageFactory | undefined,
): FsImageDataUrlResult {
  const maxEdge = normalizePreviewMaxEdge(requestedMaxEdge);
  if (!maxEdge || result.kind !== "image" || !result.dataUrl) return result;
  if (typeof factory?.createFromBuffer !== "function") return result;

  const match = DATA_URL_RE.exec(result.dataUrl);
  if (!match) return result;
  const sourceMime = match[1].toLowerCase();
  if (sourceMime === "image/svg+xml" || sourceMime === "image/gif") return result;

  const sourceBytes = Buffer.from(match[2], "base64");
  if (!sourceBytes.length) return result;

  const digest = createHash("sha1").update(sourceBytes).digest("hex");
  const cacheKey = `${digest}\u0000${maxEdge}`;
  const cached = previewCache.get(cacheKey);
  if (cached) {
    // Refresh LRU recency so hot inline images stay cached under scroll pressure.
    previewCache.delete(cacheKey);
    previewCache.set(cacheKey, cached);
    return {
      kind: "image",
      dataUrl: cached.dataUrl,
      size: cached.size,
      width: cached.width,
      height: cached.height,
      downscaled: cached.downscaled,
      sourceMime: cached.sourceMime,
    };
  }

  let img: NativeImageInstance;
  try {
    img = factory.createFromBuffer(sourceBytes);
  } catch {
    return result;
  }
  if (!img || img.isEmpty()) return result;
  const { width, height } = img.getSize();
  if (width <= 0 || height <= 0) return result;

  const longest = Math.max(width, height);
  if (longest <= maxEdge) {
    const entry: CachedPreview = {
      dataUrl: result.dataUrl,
      size: result.size ?? sourceBytes.length,
      width,
      height,
      downscaled: false,
      sourceMime,
    };
    rememberPreview(cacheKey, entry);
    return { ...result, width, height, downscaled: false, sourceMime };
  }

  const scale = maxEdge / longest;
  const targetWidth = Math.max(1, Math.round(width * scale));
  const targetHeight = Math.max(1, Math.round(height * scale));
  const resized = img.resize({ width: targetWidth, height: targetHeight, quality: "good" });
  if (resized.isEmpty()) return { ...result, width, height, downscaled: false, sourceMime };

  const keepAlphaPng = sourceMime === "image/png" && pngHasTransparency(sourceBytes);
  let outBytes: Buffer;
  let outMime: string;
  if (keepAlphaPng) {
    outBytes = resized.toPNG();
    outMime = "image/png";
  } else {
    const jpeg = resized.toJPEG(JPEG_QUALITY);
    if (jpeg.length > 0) {
      outBytes = jpeg;
      outMime = "image/jpeg";
    } else {
      outBytes = resized.toPNG();
      outMime = "image/png";
    }
  }

  if (!outBytes.length || outBytes.length >= sourceBytes.length) {
    const entry: CachedPreview = {
      dataUrl: result.dataUrl,
      size: result.size ?? sourceBytes.length,
      width,
      height,
      downscaled: false,
      sourceMime,
    };
    rememberPreview(cacheKey, entry);
    return { ...result, width, height, downscaled: false, sourceMime };
  }

  const nextDataUrl = `data:${outMime};base64,${outBytes.toString("base64")}`;
  const entry: CachedPreview = {
    dataUrl: nextDataUrl,
    size: outBytes.length,
    width,
    height,
    downscaled: true,
    sourceMime,
  };
  rememberPreview(cacheKey, entry);
  return {
    kind: "image",
    dataUrl: nextDataUrl,
    size: outBytes.length,
    width,
    height,
    downscaled: true,
    sourceMime,
  };
}

export function clearImagePreviewResizeCacheForTest(): void {
  previewCache.clear();
  previewCacheBytes = 0;
}
