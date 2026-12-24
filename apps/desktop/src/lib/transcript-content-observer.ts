import { ENTRY_SCREENS, EXIT_SCREENS } from "./transcript-content-window";

export interface TranscriptViewportMetrics {
  top: number;
  height: number;
}

type ContentListener = (metrics: TranscriptViewportMetrics) => void;

/** Two boundaries per viewport, not two observers per row. Native intersections
 * wake just the shells crossing a boundary, including after an instant jump.
 * Read current geometry at delivery: a fast reversal can obsolete queued entries. */
class TranscriptContentObserver {
  private readonly listeners = new Map<HTMLElement, ContentListener>();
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
        } else this.schedule(target as HTMLElement);
      }
    });
    this.resize.observe(viewport);
    if (typeof IntersectionObserver === "undefined") {
      viewport.addEventListener("scroll", this.scheduleAll, { passive: true });
    } else this.updateBoundaries();
    viewport.addEventListener("focusin", this.scheduleAll);
    viewport.addEventListener("focusout", this.scheduleAll);
    viewport.ownerDocument.addEventListener("selectionchange", this.handleSelectionChange);
  }

  private updateBoundaries() {
    const height = this.viewport.clientHeight;
    if (typeof IntersectionObserver === "undefined" || height === this.height) return;
    this.height = height;
    for (const observer of this.boundaries) observer.disconnect();
    this.boundaries = height > 0 ? [ENTRY_SCREENS, EXIT_SCREENS].map(screens => {
      const observer = new IntersectionObserver(entries => {
        for (const entry of entries) this.schedule(entry.target as HTMLElement);
      }, { root: this.viewport, rootMargin: `${height * screens}px 0px` });
      for (const element of this.listeners.keys()) observer.observe(element);
      return observer;
    }) : [];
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
    // Caret moves inside the composer fire document selectionchange on every
    // keystroke; wake transcript shells only when a non-collapsed selection
    // lives in or just left this scroll viewport.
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

  add(element: HTMLElement, listener: ContentListener): () => void {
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
      observers.delete(this.viewport);
    };
  }
}

const observers = new WeakMap<HTMLElement, TranscriptContentObserver>();

export function observeTranscriptContent(element: HTMLElement, listener: ContentListener): () => void {
  const viewport = element.closest<HTMLElement>(".thread-scroll");
  if (!viewport) return () => {};
  let observer = observers.get(viewport);
  if (!observer) {
    observer = new TranscriptContentObserver(viewport);
    observers.set(viewport, observer);
  }
  return observer.add(element, listener);
}

/** Re-check one observed shell on the next frame (e.g. after remounting on a width change). */
export function scheduleTranscriptContent(element: HTMLElement): void {
  const viewport = element.closest<HTMLElement>(".thread-scroll");
  if (!viewport) return;
  observers.get(viewport)?.schedule(element);
}
