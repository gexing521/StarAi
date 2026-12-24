import { useLayoutEffect, useRef, useState } from "react";
import {
  shouldMountTranscriptContent,
  TURN_ENTRY_SCREENS,
  TURN_EXIT_SCREENS,
} from "../lib/transcript-content-window";
import {
  observeTranscriptTurnWindow,
  scheduleTranscriptTurnWindow,
} from "../lib/transcript-turn-window";

export type TurnWindowSnapshot = {
  source: unknown;
  height: number;
  width: number;
};

/**
 * Bidirectional viewport virtualization for complete transcript turns.
 * Keeps the outer `[data-minimap-id]` row addressable at its exact measured
 * height while releasing nested React subtrees and DOM nodes once a settled
 * turn scrolls beyond `TURN_EXIT_SCREENS` viewports.
 */
export function useTranscriptTurnWindow<T extends HTMLElement>(
  source: unknown,
  enabled: boolean,
  bodySelector = ".message-col",
) {
  const ref = useRef<T>(null);
  const [saved, setSaved] = useState<TurnWindowSnapshot | null>(null);
  const snapshot = enabled && saved?.source === source ? saved : null;
  const current = useRef(snapshot);

  useLayoutEffect(() => {
    const wasRecycled = current.current !== null;
    current.current = snapshot;
    if (saved && !snapshot) setSaved(null);
    if (wasRecycled && !snapshot && enabled && ref.current) {
      scheduleTranscriptTurnWindow(ref.current);
    }
  }, [enabled, saved, snapshot]);

  useLayoutEffect(() => {
    const element = ref.current;
    const viewport = element?.closest<HTMLElement>(".thread-scroll");
    if (!enabled || !element || !viewport) return;
    return observeTranscriptTurnWindow(element, (viewportMetrics) => {
      if (!element.isConnected || !viewportMetrics.height) return;
      const previous = current.current;
      const rect = element.getBoundingClientRect();
      const top = rect.top - viewportMetrics.top;
      const selection = element.ownerDocument.getSelection();
      if (selection && !selection.isCollapsed && selection.containsNode(element, true)) return;
      const mounted = shouldMountTranscriptContent({
        top,
        bottom: top + rect.height,
        viewportHeight: viewportMetrics.height,
        width: rect.width,
        measuredWidth: previous?.width ?? rect.width,
        measuredHeight: previous?.height ?? (rect.height > 0 ? rect.height : null),
        mounted: !previous,
        protected:
          element.contains(element.ownerDocument.activeElement) ||
          Boolean(element.closest(".transcript-search-target")) ||
          Boolean(element.querySelector(".transcript-search-target")) ||
          Boolean(element.querySelector("details[open]")),
        entryScreens: TURN_ENTRY_SCREENS,
        exitScreens: TURN_EXIT_SCREENS,
      });
      if (mounted) {
        if (previous) setSaved(null);
        return;
      }
      if (previous) return;
      const height = bodySelector
        ? element.querySelector(bodySelector)?.getBoundingClientRect().height
        : rect.height;
      if (height && height > 0) {
        setSaved({ source, height, width: rect.width });
      }
    });
  }, [bodySelector, enabled, source]);

  return { ref, snapshot };
}
