/**
 * Safe inline raster `data:image/...;base64,...` extraction for Markdown
 * rendering, plus source-offset / line-mapping helpers for file previews.
 *
 * Large exported Markdown documents (e.g. Feishu/Notion/Typora specs) often
 * embed megabytes of base64-encoded PNG/JPEG screenshots inside `![alt](data:...)`.
 * Replacing validated raster data URIs with compact protocol-free tokens before
 * math normalization, block splitting, and remark/rehype parsing keeps parsing
 * linear and prevents the 128 KiB sync Markdown guard from falling back to raw
 * source text, while never opening `data:` or `image/svg+xml` in HTML sanitizers.
 */

const SAFE_RASTER_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif);base64,[A-Za-z0-9+/=]+$/i;

const HAS_DATA_IMAGE_RE = /data:image\//i;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const REF_DEF_PREFIX_RE = /^[ \t]{0,3}\[[^\]\r\n]+\]:[ \t]*/;

type OffsetSegment = {
  /** Start offset in compacted text. */
  compactedStart: number;
  /** End offset in compacted text (exclusive). */
  compactedEnd: number;
  /** Start offset in original source. */
  originalStart: number;
  /** End offset in original source (exclusive). */
  originalEnd: number;
  /** Cumulative `(original - compacted)` delta starting at `compactedEnd`. */
  deltaAfter: number;
};

export type PreparedMarkdownInlineImages = {
  /** Markdown source with validated raster data-URI image destinations compacted. */
  text: string;
  /** Placeholder token -> validated raster `data:image/...;base64,...` URI. */
  images: ReadonlyMap<string, string>;
  /** Map a character offset in `text` back to the exact character offset in `source`. */
  mapOffset: (offset: number) => number;
};

const EMPTY_IMAGE_MAP: ReadonlyMap<string, string> = new Map();
const identityOffset = (offset: number): number => offset;

export function isSafeRasterDataImageUri(value: string): boolean {
  return SAFE_RASTER_DATA_IMAGE_RE.test(value);
}

function chooseTokenPrefix(source: string): string {
  let prefix = "__pi_inline_img__";
  let suffix = 1;
  while (source.includes(prefix)) {
    prefix = `__pi_inline_img_${suffix}__`;
    suffix += 1;
  }
  return prefix;
}

function isHorizontalSpace(code: number): boolean {
  return code === 0x20 || code === 0x09;
}

function isClosingTitleRest(line: string, start: number, closeParen: number): boolean {
  let cursor = start;
  while (cursor < closeParen && isHorizontalSpace(line.charCodeAt(cursor))) {
    cursor += 1;
  }
  if (cursor === closeParen) return true;
  const quote = line[cursor];
  if (quote !== '"' && quote !== "'") return false;
  cursor += 1;
  while (cursor < closeParen) {
    if (line[cursor] === "\\" && cursor + 1 < closeParen) {
      cursor += 2;
      continue;
    }
    if (line[cursor] === quote) {
      cursor += 1;
      while (cursor < closeParen && isHorizontalSpace(line.charCodeAt(cursor))) {
        cursor += 1;
      }
      return cursor === closeParen;
    }
    cursor += 1;
  }
  return false;
}

type ReplacementSpan = {
  start: number;
  end: number;
  uri: string;
};

/** Scan one non-fenced Markdown line for validated raster data-URI image destinations. */
function findLineReplacements(
  line: string,
  lineOffset: number,
  out: ReplacementSpan[],
): void {
  if (!HAS_DATA_IMAGE_RE.test(line)) return;

  // Reference-style image definition: `[img1]: data:image/png;base64,...`
  const refMatch = REF_DEF_PREFIX_RE.exec(line);
  if (refMatch) {
    let cursor = refMatch[0].length;
    const angle = line[cursor] === "<";
    if (angle) cursor += 1;
    const destStart = cursor;
    while (
      cursor < line.length &&
      (angle
        ? line[cursor] !== ">" && line[cursor] !== "\r"
        : !isHorizontalSpace(line.charCodeAt(cursor)) && line[cursor] !== "\r")
    ) {
      cursor += 1;
    }
    const destEnd = cursor;
    if (!angle || line[cursor] === ">") {
      const candidate = line.slice(destStart, destEnd);
      if (isSafeRasterDataImageUri(candidate)) {
        out.push({
          start: lineOffset + destStart,
          end: lineOffset + destEnd,
          uri: candidate,
        });
        return;
      }
    }
  }

  let cursor = 0;
  let codeTicks = 0;
  while (cursor < line.length) {
    if (line[cursor] === "`") {
      let ticks = 1;
      while (line[cursor + ticks] === "`") ticks += 1;
      if (codeTicks === 0) codeTicks = ticks;
      else if (codeTicks === ticks) codeTicks = 0;
      cursor += ticks;
      continue;
    }
    if (codeTicks > 0) {
      cursor += 1;
      continue;
    }
    if (line[cursor] === "\\" && cursor + 1 < line.length) {
      cursor += 2;
      continue;
    }
    if (line[cursor] === "!" && line[cursor + 1] === "[") {
      // Find matching `]` on the same line (ignoring escaped characters).
      let altEnd = cursor + 2;
      let depth = 1;
      while (altEnd < line.length && depth > 0) {
        if (line[altEnd] === "\\" && altEnd + 1 < line.length) {
          altEnd += 2;
          continue;
        }
        if (line[altEnd] === "[") depth += 1;
        else if (line[altEnd] === "]") depth -= 1;
        if (depth > 0) altEnd += 1;
      }
      if (depth === 0 && line[altEnd + 1] === "(") {
        let destCursor = altEnd + 2;
        while (destCursor < line.length && isHorizontalSpace(line.charCodeAt(destCursor))) {
          destCursor += 1;
        }
        const angle = line[destCursor] === "<";
        if (angle) destCursor += 1;
        if (
          destCursor + 11 <= line.length &&
          line.slice(destCursor, destCursor + 11).toLowerCase() === "data:image/"
        ) {
          const destStart = destCursor;
          while (
            destCursor < line.length &&
            (angle
              ? line[destCursor] !== ">"
              : line[destCursor] !== ")" && !isHorizontalSpace(line.charCodeAt(destCursor)))
          ) {
            destCursor += 1;
          }
          const destEnd = destCursor;
          let afterDest = destEnd;
          if (angle) {
            if (line[afterDest] !== ">") {
              cursor = altEnd + 2;
              continue;
            }
            afterDest += 1;
          }
          const closeParen = line.indexOf(")", afterDest);
          if (closeParen !== -1 && isClosingTitleRest(line, afterDest, closeParen)) {
            const candidate = line.slice(destStart, destEnd);
            if (isSafeRasterDataImageUri(candidate)) {
              out.push({
                start: lineOffset + destStart,
                end: lineOffset + destEnd,
                uri: candidate,
              });
              cursor = closeParen + 1;
              continue;
            }
          }
        }
      }
    }
    cursor += 1;
  }
}

function createOffsetMapper(segments: readonly OffsetSegment[]): (offset: number) => number {
  return (offset: number) => {
    let low = 0;
    let high = segments.length - 1;
    let preceding = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const seg = segments[mid];
      if (offset < seg.compactedStart) {
        high = mid - 1;
      } else if (offset >= seg.compactedEnd) {
        preceding = mid;
        low = mid + 1;
      } else {
        // Offset lies inside a placeholder token; map to the start of the
        // original data URI span so anchors stay bounded within the image.
        return seg.originalStart;
      }
    }
    return preceding === -1 ? offset : offset + segments[preceding].deltaAfter;
  };
}

/**
 * Extract validated inline raster `data:image/...;base64,...` Markdown image
 * destinations into a side map so downstream Markdown parsing only processes
 * compact placeholder tokens while preserving exact original source offsets.
 */
export function extractMarkdownInlineImages(source: string): PreparedMarkdownInlineImages {
  if (!source || !HAS_DATA_IMAGE_RE.test(source)) {
    return { text: source, images: EMPTY_IMAGE_MAP, mapOffset: identityOffset };
  }

  const replacements: ReplacementSpan[] = [];
  let fence: { char: "`" | "~"; length: number } | null = null;
  let lineStart = 0;

  while (lineStart < source.length) {
    const nl = source.indexOf("\n", lineStart);
    const lineEnd = nl === -1 ? source.length : nl;
    const line = source.slice(lineStart, lineEnd);
    const body = line.endsWith("\r") ? line.slice(0, -1) : line;
    const fenceMatch = FENCE_OPEN_RE.exec(body);

    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence.char &&
        fenceMatch[1].length >= fence.length &&
        !fenceMatch[2].trim()
      ) {
        fence = null;
      }
    } else if (fenceMatch) {
      fence = {
        char: fenceMatch[1][0] as "`" | "~",
        length: fenceMatch[1].length,
      };
    } else {
      findLineReplacements(body, lineStart, replacements);
    }

    lineStart = nl === -1 ? source.length : nl + 1;
  }

  if (replacements.length === 0) {
    return { text: source, images: EMPTY_IMAGE_MAP, mapOffset: identityOffset };
  }

  const prefix = chooseTokenPrefix(source);
  const images = new Map<string, string>();
  const chunks: string[] = [];
  const segments: OffsetSegment[] = [];
  let sourceCursor = 0;
  let compactedLength = 0;
  let cumulativeDelta = 0;

  for (let i = 0; i < replacements.length; i += 1) {
    const span = replacements[i];
    const token = `${prefix}/${i}`;
    images.set(token, span.uri);

    const before = source.slice(sourceCursor, span.start);
    chunks.push(before, token);
    compactedLength += before.length;

    const compactedStart = compactedLength;
    const compactedEnd = compactedStart + token.length;
    cumulativeDelta += (span.end - span.start) - token.length;
    segments.push({
      compactedStart,
      compactedEnd,
      originalStart: span.start,
      originalEnd: span.end,
      deltaAfter: cumulativeDelta,
    });

    compactedLength = compactedEnd;
    sourceCursor = span.end;
  }

  if (sourceCursor < source.length) {
    chunks.push(source.slice(sourceCursor));
  }

  return {
    text: chunks.join(""),
    images,
    mapOffset: createOffsetMapper(segments),
  };
}

/** Return the 0-based UTF-16 character offset where a 1-based line begins. */
export function lineStartOffset(content: string, line: number): number {
  if (!content || line <= 1) return 0;
  let currentLine = 1;
  let index = 0;
  while (currentLine < line) {
    const next = content.indexOf("\n", index);
    if (next === -1) return content.length;
    index = next + 1;
    currentLine += 1;
  }
  return index;
}

/**
 * Locate the rendered Markdown element best matching an original source offset.
 * Prefers the tightest element covering `offset`, falling back to the nearest
 * following element (for blank lines) or the last preceding element.
 */
export function findMarkdownElementForOffset(
  container: ParentNode,
  offset: number,
): Element | null {
  const nodes = container.querySelectorAll("[data-source-start][data-source-end]");
  let bestContaining: Element | null = null;
  let bestContainingSpan = Number.POSITIVE_INFINITY;
  let nearestFollowing: Element | null = null;
  let nearestFollowingStart = Number.POSITIVE_INFINITY;
  let lastPreceding: Element | null = null;
  let lastPrecedingEnd = -1;

  for (const node of nodes) {
    const start = Number(node.getAttribute("data-source-start"));
    const end = Number(node.getAttribute("data-source-end"));
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

    if (start <= offset && offset <= end) {
      const span = end - start;
      if (span <= bestContainingSpan) {
        bestContainingSpan = span;
        bestContaining = node;
      }
    } else if (start > offset && start < nearestFollowingStart) {
      nearestFollowingStart = start;
      nearestFollowing = node;
    } else if (end < offset && end >= lastPrecedingEnd) {
      lastPrecedingEnd = end;
      lastPreceding = node;
    }
  }

  return bestContaining ?? nearestFollowing ?? lastPreceding;
}
