import {
  COMPUTER_MAX_LABEL_CHARS,
  COMPUTER_MAX_NODES,
  type ComputerInspection,
  type ComputerNode,
  type ComputerNormRect,
  type ComputerOcrBox,
  type ComputerRect,
} from "@pi-desktop/shared";

/** Grid dimension used for pre-annotation frame signatures (32x32 = 1024 cells). */
export const FRAME_SIGNATURE_GRID = 32;

/** Threshold below which sparse accessibility trees trigger native OS OCR fallback. */
const SPARSE_A11Y_NODE_THRESHOLD = 12;

/** 3x5 bitmap glyphs for digits 0-9 (3 bits wide x 5 rows, MSB left). */
export const DIGIT_GLYPHS: readonly number[][] = [
  [0b111, 0b101, 0b101, 0b101, 0b111], // 0
  [0b010, 0b110, 0b010, 0b010, 0b111], // 1
  [0b111, 0b001, 0b111, 0b100, 0b111], // 2
  [0b111, 0b001, 0b111, 0b001, 0b111], // 3
  [0b101, 0b101, 0b111, 0b001, 0b001], // 4
  [0b111, 0b100, 0b111, 0b001, 0b111], // 5
  [0b111, 0b100, 0b111, 0b101, 0b111], // 6
  [0b111, 0b001, 0b010, 0b010, 0b010], // 7
  [0b111, 0b101, 0b111, 0b101, 0b111], // 8
  [0b111, 0b101, 0b111, 0b001, 0b111], // 9
];

/**
 * Downsample a raw BGRA bitmap into a compact `grid x grid` luminance signature.
 *
 * Run this *before* drawing Set-of-Mark overlays so renumbered badges do not
 * look like UI changes.
 */
export function sampleFrameSignature(
  bitmap: Uint8Array,
  width: number,
  height: number,
  grid = FRAME_SIGNATURE_GRID,
): Uint8Array | undefined {
  if (width < 4 || height < 4 || grid < 2 || bitmap.length < width * height * 4) {
    return undefined;
  }
  const signature = new Uint8Array(grid * grid);
  for (let gy = 0; gy < grid; gy += 1) {
    const y0 = Math.floor((gy * height) / grid);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / grid));
    const stepY = Math.max(1, Math.floor((y1 - y0) / 4));
    for (let gx = 0; gx < grid; gx += 1) {
      const x0 = Math.floor((gx * width) / grid);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / grid));
      const stepX = Math.max(1, Math.floor((x1 - x0) / 4));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y += stepY) {
        const rowOffset = y * width * 4;
        for (let x = x0; x < x1; x += stepX) {
          const idx = rowOffset + x * 4;
          const b = bitmap[idx];
          const g = bitmap[idx + 1];
          const r = bitmap[idx + 2];
          sum += (77 * r + 150 * g + 29 * b) >> 8;
          count += 1;
        }
      }
      signature[gy * grid + gx] = count > 0 ? Math.round(sum / count) : 0;
    }
  }
  return signature;
}

/**
 * Crop a BGRA bitmap to a normalized `0..1000` sub-region and downscale only if
 * the cropped region exceeds `maxEdge`.
 */
export function cropAndScaleBgra(
  bitmap: Uint8Array,
  imgWidth: number,
  imgHeight: number,
  normRect: ComputerNormRect,
  maxEdge = 1_280,
): { bitmap: Uint8Array; width: number; height: number } | undefined {
  if (imgWidth < 16 || imgHeight < 16 || bitmap.length < imgWidth * imgHeight * 4) {
    return undefined;
  }
  const x0 = Math.min(imgWidth - 1, Math.max(0, Math.floor((normRect.x / 1_000) * imgWidth)));
  const y0 = Math.min(imgHeight - 1, Math.max(0, Math.floor((normRect.y / 1_000) * imgHeight)));
  const x1 = Math.min(
    imgWidth,
    Math.max(x0 + 1, Math.ceil(((normRect.x + normRect.width) / 1_000) * imgWidth)),
  );
  const y1 = Math.min(
    imgHeight,
    Math.max(y0 + 1, Math.ceil(((normRect.y + normRect.height) / 1_000) * imgHeight)),
  );
  const cropW = x1 - x0;
  const cropH = y1 - y0;
  if (cropW < 8 || cropH < 8) return undefined;

  const longest = Math.max(cropW, cropH);
  const scale = longest > maxEdge ? maxEdge / longest : 1;
  const outW = Math.max(1, Math.round(cropW * scale));
  const outH = Math.max(1, Math.round(cropH * scale));
  const out = new Uint8Array(outW * outH * 4);

  if (outW === cropW && outH === cropH) {
    for (let y = 0; y < cropH; y += 1) {
      const srcStart = ((y0 + y) * imgWidth + x0) * 4;
      out.set(bitmap.subarray(srcStart, srcStart + cropW * 4), y * cropW * 4);
    }
    return { bitmap: out, width: outW, height: outH };
  }

  for (let oy = 0; oy < outH; oy += 1) {
    const sy = Math.min(imgHeight - 1, y0 + Math.floor((oy * cropH) / outH));
    for (let ox = 0; ox < outW; ox += 1) {
      const sx = Math.min(imgWidth - 1, x0 + Math.floor((ox * cropW) / outW));
      const src = (sy * imgWidth + sx) * 4;
      const dst = (oy * outW + ox) * 4;
      out[dst] = bitmap[src];
      out[dst + 1] = bitmap[src + 1];
      out[dst + 2] = bitmap[src + 2];
      out[dst + 3] = bitmap[src + 3];
    }
  }
  return { bitmap: out, width: outW, height: outH };
}

function blendPixelBgra(
  bitmap: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  b: number,
  g: number,
  r: number,
  alpha: number,
): void {
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const idx = (y * width + x) * 4;
  const inv = 1 - alpha;
  bitmap[idx] = Math.round(bitmap[idx] * inv + b * alpha);
  bitmap[idx + 1] = Math.round(bitmap[idx + 1] * inv + g * alpha);
  bitmap[idx + 2] = Math.round(bitmap[idx + 2] * inv + r * alpha);
  bitmap[idx + 3] = 255;
}

function drawSmallDigitsBgra(
  bitmap: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  label: string,
): void {
  const padX = 2;
  const padY = 2;
  const charW = 3;
  const charH = 5;
  const gap = 1;
  const boxW = label.length * charW + Math.max(0, label.length - 1) * gap + padX * 2;
  const boxH = charH + padY * 2;
  const bx = Math.min(Math.max(0, x0), Math.max(0, width - boxW));
  const by = Math.min(Math.max(0, y0), Math.max(0, height - boxH));

  for (let y = by; y < by + boxH; y += 1) {
    for (let x = bx; x < bx + boxW; x += 1) {
      blendPixelBgra(bitmap, width, height, x, y, 24, 24, 24, 0.72);
    }
  }

  let cursorX = bx + padX;
  const cursorY = by + padY;
  for (let i = 0; i < label.length; i += 1) {
    const digit = label.charCodeAt(i) - 48;
    const glyph = DIGIT_GLYPHS[digit];
    if (glyph) {
      for (let row = 0; row < 5; row += 1) {
        const bits = glyph[row];
        for (let col = 0; col < 3; col += 1) {
          if ((bits & (1 << (2 - col))) !== 0) {
            blendPixelBgra(bitmap, width, height, cursorX + col, cursorY + row, 255, 255, 255, 1);
          }
        }
      }
    }
    cursorX += charW + gap;
  }
}

/**
 * Draw subtle dashed 0..1000 coordinate reference lines at 250 / 500 / 750 on
 * zoomed crops so vision models read fine `normPoint` coordinates accurately.
 */
export function drawZoomGridBgra(bitmap: Uint8Array, width: number, height: number): void {
  if (width < 48 || height < 48 || bitmap.length < width * height * 4) return;
  const ticks = [250, 500, 750];
  for (const tick of ticks) {
    const gx = Math.round((tick / 1_000) * (width - 1));
    const gy = Math.round((tick / 1_000) * (height - 1));
    for (let y = 0; y < height; y += 1) {
      if ((y & 7) < 4) {
        blendPixelBgra(bitmap, width, height, gx, y, 255, 180, 0, 0.42);
      }
    }
    for (let x = 0; x < width; x += 1) {
      if ((x & 7) < 4) {
        blendPixelBgra(bitmap, width, height, x, gy, 255, 180, 0, 0.42);
      }
    }
    drawSmallDigitsBgra(bitmap, width, height, gx + 3, 3, String(tick));
    drawSmallDigitsBgra(bitmap, width, height, 3, gy + 3, String(tick));
  }
}

/**
 * Decide whether the current accessibility inspection is sparse enough to
 * benefit from OS native OCR text-box enrichment.
 */
export function shouldRunOcrFallback(inspection: ComputerInspection): boolean {
  if (inspection.secureInput) return false;
  if (inspection.fidelity !== "full") return true;
  let useful = 0;
  for (const node of inspection.nodes) {
    if (!node.enabled || !node.bounds) continue;
    if (node.bounds.width < 4 || node.bounds.height < 4) continue;
    const isInteractive = node.actions.length > 0 || node.focused;
    const hasText = Boolean(node.label?.trim() || node.value?.trim());
    if (isInteractive || hasText) {
      useful += 1;
      if (useful >= SPARSE_A11Y_NODE_THRESHOLD) return false;
    }
  }
  return true;
}

function rectIou(a: ComputerRect, b: ComputerRect): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  const iw = Math.max(0, x1 - x0);
  const ih = Math.max(0, y1 - y0);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

function normalizeLabel(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Merge native OS OCR text boxes into an existing accessibility node list.
 *
 * Existing accessibility elements always win when they already cover the same
 * region or label; non-overlapping OCR boxes are appended in reading order so
 * custom-rendered UIs (WeChat, Feishu, Qt/Canvas apps) receive clickable SoM
 * badges without altering existing a11y indices.
 */
export function mergeOcrNodes(
  a11yNodes: readonly ComputerNode[],
  ocrBoxes: readonly ComputerOcrBox[],
  windowBounds: ComputerRect,
  maxNodes = COMPUTER_MAX_NODES,
): { nodes: ComputerNode[]; addedCount: number } {
  const base = [...a11yNodes];
  if (
    ocrBoxes.length === 0
    || base.length >= maxNodes
    || windowBounds.width < 1
    || windowBounds.height < 1
  ) {
    return { nodes: base, addedCount: 0 };
  }

  const maxContainerArea = windowBounds.width * windowBounds.height * 0.35;
  const existingBoxes = base
    .filter(
      (node): node is ComputerNode & { bounds: ComputerRect } =>
        Boolean(node.bounds && node.bounds.width >= 4 && node.bounds.height >= 4),
    )
    .map((node) => ({
      bounds: node.bounds,
      area: node.bounds.width * node.bounds.height,
      label: normalizeLabel(node.label ?? node.value ?? ""),
      interactive: node.actions.length > 0 || node.focused,
    }));

  const candidates: Array<{ text: string; bounds: ComputerRect }> = [];
  for (const box of ocrBoxes) {
    const cleaned = box.text.replace(/\s+/g, " ").trim().slice(0, COMPUTER_MAX_LABEL_CHARS);
    if (!cleaned) continue;
    if (
      !Number.isFinite(box.bounds.x)
      || !Number.isFinite(box.bounds.y)
      || !Number.isFinite(box.bounds.width)
      || !Number.isFinite(box.bounds.height)
    ) {
      continue;
    }
    const nx = Math.min(1, Math.max(0, box.bounds.x));
    const ny = Math.min(1, Math.max(0, box.bounds.y));
    const nw = Math.min(1 - nx, Math.max(0, box.bounds.width));
    const nh = Math.min(1 - ny, Math.max(0, box.bounds.height));
    const rect: ComputerRect = {
      x: windowBounds.x + nx * windowBounds.width,
      y: windowBounds.y + ny * windowBounds.height,
      width: nw * windowBounds.width,
      height: nh * windowBounds.height,
    };
    if (rect.width < 4 || rect.height < 4) continue;

    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    const normText = normalizeLabel(cleaned);
    const coveredByA11y = existingBoxes.some((existing) => {
      if (existing.area > maxContainerArea) return false;
      if (rectIou(existing.bounds, rect) >= 0.35) return true;
      const containsCenter =
        cx >= existing.bounds.x
        && cx <= existing.bounds.x + existing.bounds.width
        && cy >= existing.bounds.y
        && cy <= existing.bounds.y + existing.bounds.height;
      if (
        containsCenter
        && (existing.label === normText || (existing.interactive && existing.label.includes(normText)))
      ) {
        return true;
      }
      return false;
    });
    if (coveredByA11y) continue;
    candidates.push({ text: cleaned, bounds: rect });
  }

  candidates.sort((a, b) => {
    const rowDiff = Math.round(a.bounds.y / 14) - Math.round(b.bounds.y / 14);
    if (rowDiff !== 0) return rowDiff;
    return a.bounds.x - b.bounds.x;
  });

  let addedCount = 0;
  for (const item of candidates) {
    if (base.length >= maxNodes) break;
    addedCount += 1;
    base.push({
      uid: `ocr:${addedCount}`,
      source: "ocr",
      role: "OCR",
      label: item.text,
      hasValue: false,
      enabled: true,
      focused: false,
      bounds: item.bounds,
      actions: ["click", "double_click", "triple_click", "right_click", "hover", "set_value"],
    });
  }

  return { nodes: base, addedCount };
}
