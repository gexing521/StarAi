export const ENTRY_SCREENS = 3;
export const EXIT_SCREENS = 5;
export const TURN_ENTRY_SCREENS = 2;
export const TURN_EXIT_SCREENS = 3;

/** Fences and tables can own lazy layout, plugin state, or portalled previews. */
export function hasStatefulTranscriptContent(source: string): boolean {
  return /`{3,}|~{3,}/.test(source) ||
    /^[ \t]*\|?[ \t]*:?-+:?[ \t]*\|[ \t:|-]*$/m.test(source);
}

/** Geometry is relative to the scroll viewport, not the document. */
export interface TranscriptContentGeometry {
  top: number;
  bottom: number;
  viewportHeight: number;
  width: number;
  measuredHeight: number | null;
  measuredWidth: number | null;
  mounted: boolean;
  /** Streaming, selection, focus, or an explicit navigation target. */
  protected: boolean;
  /** Optional custom enter/exit viewport buffers (defaults to ENTRY_SCREENS/EXIT_SCREENS). */
  entryScreens?: number;
  exitScreens?: number;
}

/**
 * Retain addressable message shells while releasing expensive offscreen content.
 * Only a measurement at the current width is safe to use as a placeholder.
 * Different entry/exit buffers prevent churn near a virtualization boundary.
 * This policy does not evict history data or change the pagination cursor.
 */
export function shouldMountTranscriptContent(geometry: TranscriptContentGeometry): boolean {
  if (geometry.protected) return true;
  if (geometry.viewportHeight === 0) return geometry.mounted;
  const { top, bottom, width, measuredHeight, measuredWidth, viewportHeight } = geometry;
  if (
    !Number.isFinite(top) || !Number.isFinite(bottom) || bottom < top ||
    !Number.isFinite(viewportHeight) || viewportHeight < 0 ||
    !Number.isFinite(width) || width <= 0 ||
    measuredHeight === null || !Number.isFinite(measuredHeight) || measuredHeight < 0 ||
    measuredWidth === null || !Number.isFinite(measuredWidth) || measuredWidth !== width
  ) return true;
  const entryScreens = geometry.entryScreens ?? ENTRY_SCREENS;
  const exitScreens = geometry.exitScreens ?? EXIT_SCREENS;
  const buffer = viewportHeight * (geometry.mounted ? exitScreens : entryScreens);
  return bottom >= -buffer && top <= viewportHeight + buffer;
}
