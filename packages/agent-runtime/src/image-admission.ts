/**
 * Last-view pixel admission for provider image blocks (issue #1913).
 *
 * Host Read and prompt attachments refuse an oversized image before it is
 * persisted, but older sessions, plugin and MCP tool results can still carry
 * one. A provider rejects such an image with a non-retriable 400, and every
 * later request replays it, so the session can never continue. Replacing the
 * block with a notice is deterministic for the same bytes: the request prefix
 * stays stable across turns and prompt caching keeps working.
 *
 * For Anthropic / Claude requests carrying more than 20 images, Anthropic
 * lowers the per-image longest-edge ceiling from 8000 px to 2000 px. Rather
 * than blinding the model by dropping those frames, `admitAnthropicManyImages`
 * transparently downscales >2000 px images to fit within 2000 px using Photon
 * WASM, caches the resized bytes by content hash so prompt caching stays warm
 * across turns, and keeps full-resolution originals untouched on disk.
 */
import { createHash } from "node:crypto";
import type { ImageContent, Message } from "@earendil-works/pi-ai";
import { resizeImage } from "@earendil-works/pi-coding-agent";
import {
  ANTHROPIC_MANY_IMAGE_MAX_EDGE_PX,
  ANTHROPIC_MANY_IMAGE_THRESHOLD,
  type ImageDimensions,
  imageExceedsInlineDimensions,
  isStarAiProviderId,
  omittedImageNotice,
  omittedManyImageNotice,
  probeBase64ImageDimensions,
  resizedManyImageNotice,
  starAiGroupService,
} from "@pi-desktop/shared";

type ContentBlock = Exclude<Message["content"], string>[number];

export type AnthropicImageLimitTarget = {
  api?: string;
  modelId?: string;
  provider?: string;
  providerId?: string;
  providerName?: string;
};

export type ManyImageResizeResult = {
  data: string;
  mimeType: string;
  originalWidth: number;
  originalHeight: number;
  width: number;
  height: number;
  wasResized: boolean;
};

export type ManyImageResizer = (
  inputBytes: Uint8Array,
  mimeType: string,
  options: { maxWidth: number; maxHeight: number },
) => Promise<ManyImageResizeResult | null>;

export type ManyImageAdmissionOptions = {
  threshold?: number;
  maxEdgePx?: number;
  resizer?: ManyImageResizer;
};

type ResizeCacheEntry =
  | {
      kind: "resized";
      data: string;
      mimeType: string;
      original: ImageDimensions;
      resized: ImageDimensions;
    }
  | { kind: "failed" };

const MAX_RESIZED_IMAGE_CACHE_ENTRIES = 128;
const resizedImageCache = new Map<string, ResizeCacheEntry>();

function readResizeCache(key: string): ResizeCacheEntry | undefined {
  const cached = resizedImageCache.get(key);
  if (!cached) return undefined;
  resizedImageCache.delete(key);
  resizedImageCache.set(key, cached);
  return cached;
}

function writeResizeCache(key: string, entry: ResizeCacheEntry): void {
  if (resizedImageCache.has(key)) {
    resizedImageCache.delete(key);
  } else if (resizedImageCache.size >= MAX_RESIZED_IMAGE_CACHE_ENTRIES) {
    const oldest = resizedImageCache.keys().next().value;
    if (oldest !== undefined) resizedImageCache.delete(oldest);
  }
  resizedImageCache.set(key, entry);
}

/** Clear the process-wide resized-image cache (intended for tests). */
export function clearAnthropicImageResizeCache(): void {
  resizedImageCache.clear();
}

/**
 * Whether outgoing requests for this target are subject to Anthropic's
 * 2000 px longest-edge limit once more than 20 images appear in a request.
 */
export function usesAnthropicManyImageLimit(
  target?: AnthropicImageLimitTarget | null,
): boolean {
  if (!target) return false;
  if (target.api === "anthropic-messages") return true;
  if (typeof target.modelId === "string" && /claude/i.test(target.modelId)) {
    return true;
  }
  if (typeof target.provider === "string" && /anthropic/i.test(target.provider)) {
    return true;
  }
  if (
    target.providerId &&
    isStarAiProviderId(target.providerId) &&
    typeof target.providerName === "string" &&
    starAiGroupService(target.providerName) === "claude"
  ) {
    return true;
  }
  return false;
}

/** Count inline image blocks across user and tool result messages. */
export function countInlineImages(messages: readonly Message[]): number {
  let count = 0;
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "toolResult") continue;
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content as ContentBlock[]) {
      if (block.type === "image" && typeof block.data === "string") {
        count += 1;
      }
    }
  }
  return count;
}

/**
 * Fast synchronous check so turns within the 20-image threshold (or without
 * any >2000 px image) avoid async work and keep synchronous call sites fast.
 */
export function needsAnthropicManyImageAdaptation(
  messages: readonly Message[],
  target?: AnthropicImageLimitTarget | null,
  options?: Pick<ManyImageAdmissionOptions, "threshold" | "maxEdgePx">,
): boolean {
  if (!usesAnthropicManyImageLimit(target)) return false;
  const threshold = options?.threshold ?? ANTHROPIC_MANY_IMAGE_THRESHOLD;
  const maxEdgePx = options?.maxEdgePx ?? ANTHROPIC_MANY_IMAGE_MAX_EDGE_PX;
  let totalImages = 0;
  let hasOversized = false;
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "toolResult") continue;
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content as ContentBlock[]) {
      if (block.type !== "image" || typeof block.data !== "string") continue;
      totalImages += 1;
      if (!hasOversized) {
        const dimensions = probeBase64ImageDimensions(block.data);
        if (imageExceedsInlineDimensions(dimensions, maxEdgePx)) {
          hasOversized = true;
        }
      }
    }
  }
  return totalImages > threshold && hasOversized;
}

function resizeCacheKey(mimeType: string, data: string, maxEdgePx: number): string {
  return createHash("sha256")
    .update(mimeType)
    .update("\0")
    .update(data)
    .update(`\0${maxEdgePx}`)
    .digest("hex");
}

async function resizeImageForManyImageLimit(
  block: ImageContent,
  maxEdgePx: number,
  resizer: ManyImageResizer,
  useCache: boolean,
): Promise<ResizeCacheEntry> {
  const key = useCache ? resizeCacheKey(block.mimeType, block.data, maxEdgePx) : "";
  if (useCache) {
    const cached = readResizeCache(key);
    if (cached) return cached;
  }

  let entry: ResizeCacheEntry = { kind: "failed" };
  try {
    const inputBytes = Buffer.from(block.data, "base64");
    const result = await resizer(inputBytes, block.mimeType, {
      maxWidth: maxEdgePx,
      maxHeight: maxEdgePx,
    });
    if (
      result &&
      typeof result.data === "string" &&
      result.data.length > 0 &&
      result.width > 0 &&
      result.height > 0 &&
      Math.max(result.width, result.height) <= maxEdgePx
    ) {
      const probed = probeBase64ImageDimensions(result.data);
      if (!imageExceedsInlineDimensions(probed, maxEdgePx)) {
        entry = {
          kind: "resized",
          data: result.data,
          mimeType: result.mimeType || block.mimeType,
          original: {
            width: result.originalWidth,
            height: result.originalHeight,
          },
          resized: {
            width: result.width,
            height: result.height,
          },
        };
      }
    }
  } catch {
    entry = { kind: "failed" };
  }

  if (useCache) writeResizeCache(key, entry);
  return entry;
}

function admittedBlocks<T extends ContentBlock>(content: T[]): T[] {
  let next: T[] | undefined;
  content.forEach((block, index) => {
    if (block.type !== "image" || typeof block.data !== "string") return;
    const dimensions = probeBase64ImageDimensions(block.data);
    if (!imageExceedsInlineDimensions(dimensions)) return;
    next ??= content.slice();
    next[index] = { type: "text", text: omittedImageNotice(dimensions) } as T;
  });
  return next ?? content;
}

/**
 * Replace every image whose known pixel size exceeds the provider limit with
 * a text notice. Returns the input array when nothing was replaced.
 */
export function omitOversizedImages(messages: Message[]): Message[] {
  let next: Message[] | undefined;
  messages.forEach((message, index) => {
    if (message.role !== "user" && message.role !== "toolResult") return;
    if (!Array.isArray(message.content)) return;
    const content = admittedBlocks(message.content as ContentBlock[]);
    if (content === message.content) return;
    next ??= messages.slice();
    next[index] = { ...message, content } as Message;
  });
  return next ?? messages;
}

/**
 * Friendly last-view admission for Anthropic's >20-image 2000 px edge limit.
 *
 * When a Claude/Anthropic request contains more than `threshold` (20) images,
 * every image exceeding `maxEdgePx` (2000) is automatically downscaled in
 * aspect-preserving Lanczos3 quality with a coordinate-scale hint for the
 * model, keeping original transcript files intact. If a particular image
 * cannot be decoded/resized, it degrades gracefully to an explicit text notice
 * rather than letting Anthropic reject the session with HTTP 400.
 */
export async function admitAnthropicManyImages(
  messages: Message[],
  target?: AnthropicImageLimitTarget | null,
  options?: ManyImageAdmissionOptions,
): Promise<Message[]> {
  if (!needsAnthropicManyImageAdaptation(messages, target, options)) {
    return messages;
  }

  const threshold = options?.threshold ?? ANTHROPIC_MANY_IMAGE_THRESHOLD;
  const maxEdgePx = options?.maxEdgePx ?? ANTHROPIC_MANY_IMAGE_MAX_EDGE_PX;
  const resizer = options?.resizer ?? resizeImage;
  const useCache = options?.resizer === undefined;

  let nextMessages: Message[] | undefined;

  // Resize serially to match pi-coding-agent's worker lifecycle safety on
  // macOS/Node 24 (avoiding overlapping worker termination races).
  for (let messageIndex = 0; messageIndex < messages.length; messageIndex++) {
    const message = messages[messageIndex];
    if (message.role !== "user" && message.role !== "toolResult") continue;
    if (!Array.isArray(message.content)) continue;

    const blocks = message.content as ContentBlock[];
    let nextBlocks: ContentBlock[] | undefined;

    for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
      const block = blocks[blockIndex];
      if (block.type !== "image" || typeof block.data !== "string") {
        if (nextBlocks) nextBlocks.push(block);
        continue;
      }

      const dimensions = probeBase64ImageDimensions(block.data);
      if (!imageExceedsInlineDimensions(dimensions, maxEdgePx)) {
        if (nextBlocks) nextBlocks.push(block);
        continue;
      }

      nextBlocks ??= blocks.slice(0, blockIndex);
      const outcome = await resizeImageForManyImageLimit(
        block,
        maxEdgePx,
        resizer,
        useCache,
      );
      if (outcome.kind === "resized") {
        nextBlocks.push({
          ...block,
          data: outcome.data,
          mimeType: outcome.mimeType,
        });
        nextBlocks.push({
          type: "text",
          text: resizedManyImageNotice(
            outcome.original,
            outcome.resized,
            maxEdgePx,
            threshold,
          ),
        });
      } else {
        nextBlocks.push({
          type: "text",
          text: omittedManyImageNotice(dimensions, maxEdgePx, threshold),
        });
      }
    }

    if (nextBlocks) {
      nextMessages ??= messages.slice();
      nextMessages[messageIndex] = { ...message, content: nextBlocks } as Message;
    }
  }

  return nextMessages ?? messages;
}
