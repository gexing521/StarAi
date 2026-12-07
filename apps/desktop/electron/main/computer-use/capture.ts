import * as electron from "electron";
import type {
  ComputerNode,
  ComputerNormRect,
  ComputerPermissionState,
  ComputerRect,
} from "@pi-desktop/shared";
import {
  cropAndScaleBgra,
  DIGIT_GLYPHS,
  drawZoomGridBgra,
  sampleFrameSignature,
} from "./vision";

/**
 * Scope-cropped capture with Set-of-Mark (SoM) overlays, pre-annotation visual
 * diff signatures, and native-resolution zoomed crops for computer use (ADR 0342 §11).
 *
 * Chromium's `desktopCapturer` captures the granted window cleanly across
 * Windows and macOS. When interactive accessibility or native OS OCR nodes are
 * present, we draw crisp numbered red badges (`1`, `2`, ...) directly onto the
 * BGRA bitmap so any multimodal model can address elements by mark index
 * without pixel-guessing drift under HiDPI scaling.
 */

/** Longest side of the image handed to the model. */
const MAX_CAPTURE_EDGE = 1_280;
/** Highest source capture edge requested before cropping a zoomed sub-region. */
const MAX_ZOOM_SOURCE_EDGE = 3_840;
/** Cap on SoM badges drawn onto one screenshot so dense UIs stay readable. */
const MAX_SOM_MARKS = 80;

export type CapturedWindow = {
  mimeType: string;
  base64: string;
  width?: number;
  height?: number;
  /** Pre-annotation downsampled luminance grid for visual diffing. */
  frameSignature?: Uint8Array;
};

function thumbnailSize(
  bounds: ComputerRect,
  zoomRect?: ComputerNormRect,
): { width: number; height: number } {
  const width = Math.max(1, Math.round(bounds.width));
  const height = Math.max(1, Math.round(bounds.height));
  const longest = Math.max(width, height);
  const maxEdge = zoomRect
    ? Math.min(
        MAX_ZOOM_SOURCE_EDGE,
        Math.max(
          MAX_CAPTURE_EDGE,
          Math.round(
            MAX_CAPTURE_EDGE * Math.max(1_000 / Math.max(40, zoomRect.width), 1_000 / Math.max(40, zoomRect.height)),
          ),
        ),
      )
    : MAX_CAPTURE_EDGE;
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function setPixelBgra(
  bitmap: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  b: number,
  g: number,
  r: number,
): void {
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const idx = (y * width + x) * 4;
  bitmap[idx] = b;
  bitmap[idx + 1] = g;
  bitmap[idx + 2] = r;
  bitmap[idx + 3] = 255;
}

function fillRectBgra(
  bitmap: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  b: number,
  g: number,
  r: number,
): void {
  const xEnd = Math.min(width, x0 + rw);
  const yEnd = Math.min(height, y0 + rh);
  for (let y = Math.max(0, y0); y < yEnd; y++) {
    for (let x = Math.max(0, x0); x < xEnd; x++) {
      setPixelBgra(bitmap, width, height, x, y, b, g, r);
    }
  }
}

function drawRectOutlineBgra(
  bitmap: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  b: number,
  g: number,
  r: number,
): void {
  const x1 = x0 + rw - 1;
  const y1 = y0 + rh - 1;
  for (let x = x0; x <= x1; x++) {
    setPixelBgra(bitmap, width, height, x, y0, b, g, r);
    setPixelBgra(bitmap, width, height, x, y1, b, g, r);
  }
  for (let y = y0; y <= y1; y++) {
    setPixelBgra(bitmap, width, height, x0, y, b, g, r);
    setPixelBgra(bitmap, width, height, x1, y, b, g, r);
  }
}

function drawNumberBadgeBgra(
  bitmap: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  mark: number,
): { x: number; y: number; w: number; h: number } {
  const text = String(mark);
  const scale = 2;
  const charW = 3 * scale;
  const charH = 5 * scale;
  const gap = 2;
  const padX = 3;
  const padY = 2;
  const badgeW = text.length * charW + Math.max(0, text.length - 1) * gap + padX * 2;
  const badgeH = charH + padY * 2;
  const bx = Math.min(Math.max(0, x0), Math.max(0, width - badgeW));
  const by = Math.min(Math.max(0, y0), Math.max(0, height - badgeH));

  // Crimson badge background (#DC2626 -> B=38, G=38, R=220)
  fillRectBgra(bitmap, width, height, bx, by, badgeW, badgeH, 38, 38, 220);

  let cursorX = bx + padX;
  const cursorY = by + padY;
  for (let i = 0; i < text.length; i++) {
    const digit = text.charCodeAt(i) - 48;
    const glyph = DIGIT_GLYPHS[digit];
    if (glyph) {
      for (let row = 0; row < 5; row++) {
        const bits = glyph[row];
        for (let col = 0; col < 3; col++) {
          if ((bits & (1 << (2 - col))) !== 0) {
            fillRectBgra(
              bitmap,
              width,
              height,
              cursorX + col * scale,
              cursorY + row * scale,
              scale,
              scale,
              255,
              255,
              255,
            );
          }
        }
      }
    }
    cursorX += charW + gap;
  }

  return { x: bx, y: by, w: badgeW, h: badgeH };
}

/**
 * Overlay Set-of-Mark numbered boxes onto a BGRA window bitmap (or zoomed crop).
 *
 * The mark number is always `index + 1` in `nodes`, matching `[1]`, `[2]`, ...
 * in the text observation. Overlapping badges are skipped to keep dense UIs legible.
 */
export function annotateBitmapWithMarks(
  bitmap: Uint8Array,
  imgWidth: number,
  imgHeight: number,
  windowBounds: ComputerRect,
  nodes: readonly ComputerNode[],
  zoomRect?: ComputerNormRect,
): number {
  if (
    imgWidth < 16
    || imgHeight < 16
    || windowBounds.width < 1
    || windowBounds.height < 1
    || bitmap.length < imgWidth * imgHeight * 4
  ) {
    return 0;
  }
  const viewX = zoomRect ? windowBounds.x + (zoomRect.x / 1_000) * windowBounds.width : windowBounds.x;
  const viewY = zoomRect ? windowBounds.y + (zoomRect.y / 1_000) * windowBounds.height : windowBounds.y;
  const viewW = zoomRect ? (zoomRect.width / 1_000) * windowBounds.width : windowBounds.width;
  const viewH = zoomRect ? (zoomRect.height / 1_000) * windowBounds.height : windowBounds.height;
  if (viewW < 1 || viewH < 1) return 0;

  const scaleX = imgWidth / viewW;
  const scaleY = imgHeight / viewH;
  const placedBadges: { x: number; y: number; w: number; h: number }[] = [];
  let drawn = 0;

  for (let index = 0; index < nodes.length && drawn < MAX_SOM_MARKS; index++) {
    const node = nodes[index];
    if (!node.bounds || !node.enabled) continue;
    if (node.actions.length === 0 && !node.focused) continue;

    const rx = Math.round((node.bounds.x - viewX) * scaleX);
    const ry = Math.round((node.bounds.y - viewY) * scaleY);
    const rw = Math.round(node.bounds.width * scaleX);
    const rh = Math.round(node.bounds.height * scaleY);
    if (rw < 6 || rh < 6) continue;
    if (rx >= imgWidth || ry >= imgHeight || rx + rw <= 0 || ry + rh <= 0) continue;

    // Skip near-full-view boxes so the frame outline doesn't add noise.
    if (rw > imgWidth * 0.94 && rh > imgHeight * 0.94) continue;

    const clampedX = Math.max(0, rx);
    const clampedY = Math.max(0, ry);
    const clampedW = Math.min(imgWidth - clampedX, rx + rw - clampedX);
    const clampedH = Math.min(imgHeight - clampedY, ry + rh - clampedY);
    if (clampedW < 6 || clampedH < 6) continue;

    const mark = index + 1;
    const estW = String(mark).length * 8 + 8;
    const estH = 14;
    const candidateX = Math.min(clampedX, Math.max(0, imgWidth - estW));
    const candidateY = Math.min(clampedY, Math.max(0, imgHeight - estH));
    const collides = placedBadges.some(
      (b) =>
        candidateX < b.x + b.w
        && candidateX + estW > b.x
        && candidateY < b.y + b.h
        && candidateY + estH > b.y,
    );
    if (collides) continue;

    // Rose-red border (#E11D48 -> B=72, G=29, R=225) for a11y, amber-orange for OCR fallback.
    if (node.source === "ocr") {
      drawRectOutlineBgra(bitmap, imgWidth, imgHeight, clampedX, clampedY, clampedW, clampedH, 12, 118, 234);
    } else {
      drawRectOutlineBgra(bitmap, imgWidth, imgHeight, clampedX, clampedY, clampedW, clampedH, 72, 29, 225);
    }
    const badge = drawNumberBadgeBgra(bitmap, imgWidth, imgHeight, candidateX, candidateY, mark);
    placedBadges.push(badge);
    drawn += 1;
  }

  return drawn;
}

/**
 * Match a host `targetId` (`<pid>:<window>`) to a capturer source.
 *
 * Chromium names a window source `window:<native id>:<index>`, so the native
 * window handle the host measured is the join key. A source that does not
 * match is never substituted: capturing a different window would hand the
 * model pixels from outside the grant.
 */
export function captureSourceIdFor(sources: readonly { id: string }[], targetId: string): string | undefined {
  const window = targetId.split(":")[1];
  if (!window) return undefined;
  const prefix = `window:${window}:`;
  return sources.find((source) => source.id.startsWith(prefix))?.id;
}

export async function captureGrantedWindow(input: {
  targetId: string;
  bounds: ComputerRect;
  nodes?: readonly ComputerNode[];
  zoomRect?: ComputerNormRect;
  /**
   * Optional hook invoked with the clean, unannotated PNG base64 before SoM
   * badges are drawn (used for OS native OCR fallback enrichment).
   */
  enrichNodes?: (cleanPngBase64: string) => Promise<readonly ComputerNode[] | undefined>;
  log?: (message: string, data?: Record<string, unknown>) => void;
}): Promise<CapturedWindow | undefined> {
  try {
    const desktopCapturer = (electron as { desktopCapturer?: typeof import("electron").desktopCapturer })
      .desktopCapturer;
    if (!desktopCapturer) return undefined;
    const sources = await desktopCapturer.getSources({
      types: ["window"],
      thumbnailSize: thumbnailSize(input.bounds, input.zoomRect),
      fetchWindowIcons: false,
    });
    const id = captureSourceIdFor(sources, input.targetId);
    if (!id) return undefined;
    const source = sources.find((candidate) => candidate.id === id);
    if (!source || source.thumbnail.isEmpty()) return undefined;

    const size = typeof source.thumbnail.getSize === "function" ? source.thumbnail.getSize() : undefined;
    const nativeImage = (electron as { nativeImage?: typeof import("electron").nativeImage }).nativeImage;
    const canEditBitmap = Boolean(
      size
      && size.width > 0
      && size.height > 0
      && typeof source.thumbnail.toBitmap === "function"
      && typeof nativeImage?.createFromBitmap === "function",
    );

    let effectiveNodes = input.nodes;
    let cleanPngBase64: string | undefined;
    const getCleanPngBase64 = (): string => {
      if (cleanPngBase64 === undefined) {
        cleanPngBase64 = source.thumbnail.toPNG().toString("base64");
      }
      return cleanPngBase64;
    };

    if (!input.zoomRect && input.enrichNodes) {
      const enriched = await input.enrichNodes(getCleanPngBase64()).catch(() => undefined);
      if (enriched) {
        effectiveNodes = enriched;
      }
    }

    if (canEditBitmap && size && nativeImage) {
      const rawBitmap = Buffer.from(source.thumbnail.toBitmap());
      const frameSignature = !input.zoomRect
        ? sampleFrameSignature(rawBitmap, size.width, size.height)
        : undefined;

      let workBitmap: Uint8Array = rawBitmap;
      let workWidth = size.width;
      let workHeight = size.height;
      let mutated = false;

      if (input.zoomRect) {
        const cropped = cropAndScaleBgra(
          rawBitmap,
          size.width,
          size.height,
          input.zoomRect,
          MAX_CAPTURE_EDGE,
        );
        if (cropped) {
          workBitmap = cropped.bitmap;
          workWidth = cropped.width;
          workHeight = cropped.height;
          drawZoomGridBgra(workBitmap, workWidth, workHeight);
          mutated = true;
        }
      }

      if (effectiveNodes && effectiveNodes.length > 0) {
        const drawn = annotateBitmapWithMarks(
          workBitmap,
          workWidth,
          workHeight,
          input.bounds,
          effectiveNodes,
          input.zoomRect,
        );
        if (drawn > 0) mutated = true;
      }

      if (mutated) {
        const annotated = nativeImage.createFromBitmap(Buffer.from(workBitmap), {
          width: workWidth,
          height: workHeight,
        });
        return {
          mimeType: "image/png",
          base64: annotated.toPNG().toString("base64"),
          width: workWidth,
          height: workHeight,
          ...(frameSignature ? { frameSignature } : {}),
        };
      }

      return {
        mimeType: "image/png",
        base64: getCleanPngBase64(),
        width: size.width,
        height: size.height,
        ...(frameSignature ? { frameSignature } : {}),
      };
    }

    return {
      mimeType: "image/png",
      base64: getCleanPngBase64(),
      ...(size ? { width: size.width, height: size.height } : {}),
    };
  } catch (error) {
    input.log?.("computer use capture failed", {
      data: String(error),
      screenPermission: capturePermissionState(),
    });
    return undefined;
  }
}

/**
 * Human-readable diagnostic when an `a11y-and-pixels` observation receives no
 * screenshot, so the model can inform the user (especially on macOS when
 * Screen Recording permission is missing) rather than retrying blindly.
 */
export function diagnoseCaptureUnavailable(
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "darwin") {
    const status = capturePermissionState(platform);
    if (status !== "granted") {
      return "macOS Screen Recording permission is not granted for StarAI (System Settings → Privacy & Security → Screen & System Audio Recording).";
    }
  }
  return "Window screenshot capture failed for the current window.";
}

/**
 * What the doctor view can say about capture before anything is attempted.
 * host-core cannot answer this: the capture path is Chromium's, not its.
 */
export function capturePermissionState(
  platform: NodeJS.Platform = process.platform,
): ComputerPermissionState {
  if (platform === "win32") {
    // Windows window capture via Chromium desktopCapturer needs no OS grant.
    return "granted";
  }
  if (platform !== "darwin") {
    // Linux depends on the portal, which only answers when a capture is actually requested.
    return "not-requested";
  }
  try {
    const systemPreferences = (electron as { systemPreferences?: typeof import("electron").systemPreferences })
      .systemPreferences;
    const status = systemPreferences?.getMediaAccessStatus("screen");
    if (status === "granted") return "granted";
    if (status === "denied" || status === "restricted") return "denied";
    return "not-requested";
  } catch {
    return "not-requested";
  }
}
