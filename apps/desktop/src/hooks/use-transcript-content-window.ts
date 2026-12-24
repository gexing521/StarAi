import { useLayoutEffect, useRef, useState } from "react";
import { observeTranscriptContent, scheduleTranscriptContent } from "../lib/transcript-content-observer";
import { shouldMountTranscriptContent } from "../lib/transcript-content-window";

type Snapshot = { source: unknown; height: number; width: number; text: string };

/** Measurements belong to one immutable source at one width, not a message id
 * (edits reuse ids). Pass null when the caller already owns its fallback. */
export function useTranscriptContentWindow<T extends HTMLElement>(
  source: unknown, enabled: boolean, previewSelector?: string | null, bodySelector?: string,
) {
  const ref = useRef<T>(null);
  const [saved, setSaved] = useState<Snapshot | null>(null);
  const snapshot = enabled && saved?.source === source ? saved : null;
  const current = useRef(snapshot);
  useLayoutEffect(() => {
    const wasRecycled = current.current !== null;
    current.current = snapshot;
    if (saved && !snapshot) setSaved(null);
    // A horizontal resize or same-id edit can remount an offscreen shell whose
    // border-box height did not change, so neither ResizeObserver nor
    // IntersectionObserver fires again; re-check once on the next frame.
    if (wasRecycled && !snapshot && enabled && ref.current) {
      scheduleTranscriptContent(ref.current);
    }
  }, [enabled, saved, snapshot]);
  useLayoutEffect(() => {
    const element = ref.current;
    const viewport = element?.closest<HTMLElement>(".thread-scroll");
    if (!enabled || !element || !viewport) return;
    return observeTranscriptContent(element, (viewportMetrics) => {
      if (!element.isConnected || !viewportMetrics.height) return;
      const previous = current.current;
      const rect = element.getBoundingClientRect();
      const top = rect.top - viewportMetrics.top;
      const selection = element.ownerDocument.getSelection();
      // Replacing either tree would destroy an in-progress selection.
      if (selection && !selection.isCollapsed && selection.containsNode(element, true)) return;
      const mounted = shouldMountTranscriptContent({
        top, bottom: top + rect.height, viewportHeight: viewportMetrics.height,
        width: rect.width, measuredWidth: previous?.width ?? rect.width,
        measuredHeight: previous?.height ?? (rect.height > 0 ? rect.height : null),
        mounted: !previous,
        protected: element.contains(element.ownerDocument.activeElement) ||
          Boolean(element.closest(".transcript-search-target")),
      });
      if (mounted) {
        if (previous) setSaved(null);
        return;
      }
      if (previous) return;
      // Read the rendered label, never hidden destinations or raw Markdown.
      // Keep a text node visible even on jumps beyond both observer margins.
      let text = "";
      if (previewSelector !== null) {
        const preview = previewSelector ? element.querySelector<HTMLElement>(previewSelector) : element;
        text = preview?.innerText ?? "";
        if (!text.trim()) return;
      }
      // A row can own variable padding. Freeze only the body that is being
      // replaced, while observing the row's stable width and scroll position.
      const height = bodySelector ? element.querySelector(bodySelector)?.getBoundingClientRect().height : rect.height;
      if (height && height > 0) setSaved({ source, height, width: rect.width, text });
    });
  }, [bodySelector, enabled, previewSelector, source]);
  return { ref, snapshot };
}
