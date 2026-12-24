import type { AssistantTurnEntry } from "./assistant-turns";
import {
  hasStatefulTranscriptContent,
  TURN_ENTRY_SCREENS,
  TURN_EXIT_SCREENS,
} from "./transcript-content-window";
import type { TranscriptViewportMetrics } from "./transcript-content-observer";

type TurnListener = (metrics: TranscriptViewportMetrics) => void;

const PLACEHOLDER_EXCERPT_LIMIT = 280;

/**
 * Shared per-viewport turn window observer using tighter ±2 / ±3 screen
 * boundaries so hundreds of settled turns collapse to lightweight height-locked
 * placeholders without allocating per-row IntersectionObservers.
 */
class TranscriptTurnObserver {
  private readonly listeners = new Map<HTMLElement, TurnListener>();
  private readonly dirty = new Set<HTMLElement>();
  private readonly resize: ResizeObserver;
  private boundaries: IntersectionObserver[] = [];
  private height = -1;
  private frame: number | null = null;
  private hadSelectionInViewport = false;
  private readonly viewport: HTMLElement;

  constructor(viewport: HTMLElement) {
    this.viewport = viewport;
    this.resize = new ResizeObserver((entries) => {
      if (!entries?.length) return this.scheduleAll();
      for (const { target } of entries) {
        if (target === viewport) {
          this.updateBoundaries();
          this.scheduleAll();
        } else {
          this.schedule(target as HTMLElement);
        }
      }
    });
    this.resize.observe(viewport);
    if (typeof IntersectionObserver === "undefined") {
      viewport.addEventListener("scroll", this.scheduleAll, { passive: true });
    } else {
      this.updateBoundaries();
    }
    viewport.addEventListener("focusin", this.scheduleAll);
    viewport.addEventListener("focusout", this.scheduleAll);
    viewport.ownerDocument.addEventListener("selectionchange", this.handleSelectionChange);
  }

  private updateBoundaries() {
    const height = this.viewport.clientHeight;
    if (typeof IntersectionObserver === "undefined" || height === this.height) return;
    this.height = height;
    for (const observer of this.boundaries) observer.disconnect();
    this.boundaries = height > 0
      ? [TURN_ENTRY_SCREENS, TURN_EXIT_SCREENS].map((screens) => {
          const observer = new IntersectionObserver(
            (entries) => {
              for (const entry of entries) this.schedule(entry.target as HTMLElement);
            },
            { root: this.viewport, rootMargin: `${height * screens}px 0px` },
          );
          for (const element of this.listeners.keys()) observer.observe(element);
          return observer;
        })
      : [];
  }

  private readonly handleSelectionChange = () => {
    const doc = this.viewport.ownerDocument;
    if (typeof doc?.getSelection !== "function") {
      this.scheduleAll();
      return;
    }
    const selection = doc.getSelection();
    const inViewport = Boolean(
      selection &&
      !selection.isCollapsed &&
      ((selection.anchorNode && this.viewport.contains(selection.anchorNode)) ||
        (selection.focusNode && this.viewport.contains(selection.focusNode))),
    );
    if (!inViewport && !this.hadSelectionInViewport) return;
    this.hadSelectionInViewport = inViewport;
    this.scheduleAll();
  };

  private readonly scheduleAll = () => {
    for (const element of this.listeners.keys()) this.schedule(element);
  };

  schedule(element: HTMLElement) {
    if (!this.listeners.has(element)) return;
    this.dirty.add(element);
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      const batch = [...this.dirty];
      this.dirty.clear();
      const viewportHeight = this.viewport.clientHeight ?? 0;
      const viewportTop = typeof this.viewport.getBoundingClientRect === "function"
        ? this.viewport.getBoundingClientRect().top
        : 0;
      const metrics: TranscriptViewportMetrics = { top: viewportTop, height: viewportHeight };
      for (const target of batch) this.listeners.get(target)?.(metrics);
    });
  }

  add(element: HTMLElement, listener: TurnListener): () => void {
    this.listeners.set(element, listener);
    this.resize.observe(element);
    for (const observer of this.boundaries) observer.observe(element);
    this.schedule(element);
    return () => {
      this.dirty.delete(element);
      this.resize.unobserve(element);
      for (const observer of this.boundaries) observer.unobserve(element);
      this.listeners.delete(element);
      if (this.listeners.size !== 0) return;
      this.resize.disconnect();
      for (const observer of this.boundaries) observer.disconnect();
      this.viewport.removeEventListener("scroll", this.scheduleAll);
      this.viewport.removeEventListener("focusin", this.scheduleAll);
      this.viewport.removeEventListener("focusout", this.scheduleAll);
      this.viewport.ownerDocument.removeEventListener("selectionchange", this.handleSelectionChange);
      if (this.frame !== null) cancelAnimationFrame(this.frame);
      turnObservers.delete(this.viewport);
    };
  }
}

const turnObservers = new WeakMap<HTMLElement, TranscriptTurnObserver>();

export function observeTranscriptTurnWindow(
  element: HTMLElement,
  listener: TurnListener,
): () => void {
  const viewport = element.closest<HTMLElement>(".thread-scroll");
  if (!viewport) return () => {};
  let observer = turnObservers.get(viewport);
  if (!observer) {
    observer = new TranscriptTurnObserver(viewport);
    turnObservers.set(viewport, observer);
  }
  return observer.add(element, listener);
}

export function scheduleTranscriptTurnWindow(element: HTMLElement): void {
  const viewport = element.closest<HTMLElement>(".thread-scroll");
  if (!viewport) return;
  turnObservers.get(viewport)?.schedule(element);
}

/** Check whether any message, tool row, or delegated item inside a turn matches `messageId`. */
export function turnContainsMessage(
  entry: AssistantTurnEntry,
  messageId: string | undefined,
): boolean {
  if (!messageId) return false;
  if (entry.id === messageId || entry.anchorId === messageId) return true;
  for (const part of entry.parts) {
    if (part.kind === "message") {
      if (part.message.id === messageId) return true;
      continue;
    }
    for (const item of part.items) {
      if (item.message.id === messageId) return true;
      if (item.kind === "tool" && item.delegate) {
        for (const nested of item.delegate.items) {
          if (nested.message.id === messageId) return true;
        }
      }
    }
  }
  return false;
}

/**
 * Strip common Markdown formatting and hidden link URLs for short 1-frame
 * recycled placeholders so instant scrollbar jumps show clean readable text.
 */
export function stripMarkdownPreview(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*>[ \t]?/gm, "")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/(\*\*|__|~~|\*|_)(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Extract a short plain-text excerpt directly from the turn data (no DOM reads)
 * so instant scrollbar jumps show readable text during the single frame before
 * the rich turn tree remounts.
 */
export function turnPlaceholderExcerpt(entry: AssistantTurnEntry): string {
  for (let i = entry.parts.length - 1; i >= 0; i -= 1) {
    const part = entry.parts[i];
    if (part.kind === "message") {
      const text = stripMarkdownPreview(part.message.content || "");
      if (text) return text.slice(0, PLACEHOLDER_EXCERPT_LIMIT);
    }
  }
  return "";
}

export const MARKDOWN_CHUNK_SIZE = 6;
/** Plain-prose messages up to this block count recycle as a single unit via TranscriptProse. */
export const MARKDOWN_LARGE_BLOCK_THRESHOLD = 80;

export type MarkdownBlockSlice = {
  index: number;
  raw: string;
  originalRaw: string;
  start: number;
};

export type MarkdownBlockGroup =
  | { kind: "single"; key: string; item: MarkdownBlockSlice }
  | { kind: "chunk"; key: string; items: MarkdownBlockSlice[]; excerpt: string };

/**
 * Partition Markdown blocks into fixed-size recyclable chunks of consecutive
 * non-stateful blocks (paragraphs, headings, lists) while keeping stateful
 * blocks (fences, diagrams, tables) directly mounted so their interactive state
 * and lazy code/diagram lifecycle remain intact.
 */
export function partitionMarkdownBlocks(
  blocks: readonly string[],
  preparedText: string,
  chunkSize = MARKDOWN_CHUNK_SIZE,
): { groups: MarkdownBlockGroup[]; hasStateful: boolean } {
  const groups: MarkdownBlockGroup[] = [];
  let hasStateful = false;
  let sourceOffset = 0;
  let pending: MarkdownBlockSlice[] = [];

  const flushPending = () => {
    if (!pending.length) return;
    const first = pending[0];
    const last = pending[pending.length - 1];
    const excerpt = stripMarkdownPreview(
      pending
        .map((item) => item.originalRaw.trim())
        .filter(Boolean)
        .join("\n\n"),
    ).slice(0, PLACEHOLDER_EXCERPT_LIMIT);
    groups.push({
      kind: "chunk",
      key: `chunk-${first.index}-${last.index}`,
      items: pending,
      excerpt,
    });
    pending = [];
  };

  for (let index = 0; index < blocks.length; index += 1) {
    const raw = blocks[index];
    const start = sourceOffset;
    sourceOffset = start + raw.length;
    const slice: MarkdownBlockSlice = {
      index,
      raw,
      originalRaw: preparedText.slice(start, start + raw.length),
      start,
    };
    if (hasStatefulTranscriptContent(raw)) {
      hasStateful = true;
      flushPending();
      groups.push({ kind: "single", key: `block-${index}`, item: slice });
    } else {
      pending.push(slice);
      if (pending.length >= chunkSize) flushPending();
    }
  }
  flushPending();
  return { groups, hasStateful };
}
