/**
 * Lightweight frame-signature comparison for detecting actions that produced
 * no visible screen change (missed clicks, unfocused inputs, end of scroll).
 *
 * Signatures are fixed-size luminance grids sampled *before* Set-of-Mark
 * badges are drawn, so badge renumbering never looks like a real UI update.
 */

/** Cell luminance delta (0..255) that counts as a meaningful visual change. */
export const FRAME_DIFF_CELL_DELTA = 12;

/** Changed-cell ratio below which an action is considered visually stale. */
export const FRAME_DIFF_STALE_THRESHOLD = 0.004;

/**
 * Fraction of cells in `[0, 1]` whose luminance changed by at least
 * `FRAME_DIFF_CELL_DELTA`. Returns `undefined` when signatures are incompatible.
 */
export function computeFrameDiff(prev: Uint8Array, next: Uint8Array): number | undefined {
  if (prev.length === 0 || prev.length !== next.length) {
    return undefined;
  }
  let changed = 0;
  for (let i = 0; i < prev.length; i += 1) {
    if (Math.abs(prev[i] - next[i]) >= FRAME_DIFF_CELL_DELTA) {
      changed += 1;
    }
  }
  return changed / prev.length;
}
