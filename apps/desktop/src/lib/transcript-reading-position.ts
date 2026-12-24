import { transcriptHasLayout } from "./transcript-scroll";

export type TranscriptReadingAnchorTarget = "message" | "minimap";

export type TranscriptReadingPosition = {
  pinned: boolean;
  messageId?: string;
  /** Attribute namespace that matched on capture (`data-message-id` vs `data-minimap-id`). */
  anchorTarget?: TranscriptReadingAnchorTarget;
  offset: number;
  scrollTop: number;
  windowSize: number;
};
export type TranscriptDisclosureChoice = { open: boolean; revealRequest?: number };
type ReadingState = {
  position?: TranscriptReadingPosition;
  disclosures: Map<string, TranscriptDisclosureChoice>;
  delegationDisclosures?: Map<string, Map<string, TranscriptDisclosureChoice>>;
};

// Renderer-lifetime bookmarks, independent of the bounded DOM and message caches.
// No messages, elements, subscriptions, or persisted user data are retained here.
const readingStates = new Map<string, ReadingState>();
export function sessionReadingState(sessionId: string): ReadingState {
  let state = readingStates.get(sessionId);
  if (!state) {
    state = { disclosures: new Map() };
    readingStates.set(sessionId, state);
  }
  return state;
}

export function transcriptDisclosureChoices(sessionId: string, delegationId?: string) {
  const state = sessionReadingState(sessionId);
  if (delegationId === undefined) return state.disclosures;
  const tabs = state.delegationDisclosures ??= new Map();
  let choices = tabs.get(delegationId);
  if (!choices) {
    choices = new Map();
    tabs.set(delegationId, choices);
  }
  return choices;
}
export function getTranscriptReadingPosition(sessionId: string | undefined) {
  return sessionId ? readingStates.get(sessionId)?.position : undefined;
}

export type TranscriptRevealOwnership = "reading-position" | "pinned" | "retained";

/**
 * Which effect owns a pane reveal. A recorded unpinned bookmark wins over a
 * stale follow flag: follow mode can still read `true` when a send or retry hid
 * the pane, and bottoming there would undo the position the reader is meant to
 * return to (issue #1771).
 */
export function transcriptRevealOwnership(
  bookmark: TranscriptReadingPosition | undefined,
  pending: boolean,
  pinned: boolean,
): TranscriptRevealOwnership {
  if (bookmark?.pinned === false || pending) return "reading-position";
  return pinned ? "pinned" : "retained";
}
export function forgetTranscriptReadingState(sessionId: string) {
  readingStates.delete(sessionId);
}

function findFirstVisibleRow(
  rows: ArrayLike<HTMLElement>,
  viewport: { top: number; bottom: number },
): { row: HTMLElement; rect: DOMRect; index: number } | null {
  const count = rows.length;
  if (count <= 16) {
    for (let i = 0; i < count; i += 1) {
      const row = rows[i];
      const rect = row.getBoundingClientRect();
      if (rect.bottom <= viewport.top || rect.top >= viewport.bottom || rect.height === 0) continue;
      return { row, rect, index: i };
    }
    return null;
  }
  // Top-level transcript rows sit in monotonic vertical flow; binary-search
  // directly to the viewport band instead of reading rects for hundreds of rows.
  let lo = 0;
  let hi = count - 1;
  let candidate: { row: HTMLElement; rect: DOMRect; index: number } | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    let probe = mid;
    let rect = rows[probe].getBoundingClientRect();
    if (rect.height === 0) {
      let found = -1;
      for (let step = 1; mid - step >= lo || mid + step <= hi; step += 1) {
        if (mid - step >= lo) {
          const leftRect = rows[mid - step].getBoundingClientRect();
          if (leftRect.height > 0) {
            found = mid - step;
            rect = leftRect;
            break;
          }
        }
        if (mid + step <= hi) {
          const rightRect = rows[mid + step].getBoundingClientRect();
          if (rightRect.height > 0) {
            found = mid + step;
            rect = rightRect;
            break;
          }
        }
      }
      if (found === -1) break;
      probe = found;
    }
    if (rect.bottom <= viewport.top) {
      lo = probe + 1;
    } else {
      if (rect.top < viewport.bottom) {
        candidate = { row: rows[probe], rect, index: probe };
      }
      hi = probe - 1;
    }
  }
  return candidate;
}

function findVisibleMessageInRow(
  row: HTMLElement,
  rowRect: DOMRect,
  viewport: { top: number; bottom: number },
): { row: HTMLElement; rect: DOMRect } | null {
  if (row.dataset.messageId) {
    return { row, rect: rowRect };
  }
  const nested = row.querySelectorAll<HTMLElement>("[data-message-id]");
  for (let i = 0; i < nested.length; i += 1) {
    const node = nested[i];
    const rect = node.getBoundingClientRect();
    if (rect.bottom <= viewport.top || rect.top >= viewport.bottom || rect.height === 0) continue;
    return { row: node, rect };
  }
  return null;
}

/** Sample only a visible layout; hidden panes must never replace a bookmark. */
export function captureTranscriptReadingPosition(
  scroller: HTMLElement,
  content: HTMLElement,
  pinned: boolean,
  windowSize: number,
): TranscriptReadingPosition | undefined {
  if (!transcriptHasLayout(scroller)) return;
  if (pinned) return { pinned, offset: 0, scrollTop: scroller.scrollTop, windowSize };
  const viewport = scroller.getBoundingClientRect();
  // Answer groups can acquire an earlier first message when a page is prepended.
  // Anchor the visible message itself, whose identity and local offset survive
  // regrouping; use a turn only for visible content without a message node.
  // Top-level `[data-minimap-id]` rows are strictly monotonic, whereas nested
  // `[data-message-id]` nodes inside expanded subagent scrollboxes are not:
  // binary-search top-level rows in O(log N), then scan only the visible rows.
  const minimapRows = content.querySelectorAll<HTMLElement>("[data-minimap-id]");
  const canQueryInsideRows = minimapRows.length > 0 && typeof minimapRows[0]?.querySelectorAll === "function";
  if (canQueryInsideRows) {
    const firstVisible = findFirstVisibleRow(minimapRows, viewport);
    if (firstVisible) {
      for (let i = firstVisible.index; i < minimapRows.length; i += 1) {
        const topRow = minimapRows[i];
        const topRect = i === firstVisible.index ? firstVisible.rect : topRow.getBoundingClientRect();
        if (topRect.height === 0) continue;
        if (topRect.top >= viewport.bottom) break;
        if (topRect.bottom <= viewport.top) continue;
        const messageMatch = findVisibleMessageInRow(topRow, topRect, viewport);
        if (messageMatch) {
          const messageId = messageMatch.row.dataset.messageId ?? messageMatch.row.dataset.minimapId;
          if (messageId) {
            return {
              pinned,
              messageId,
              anchorTarget: "message",
              offset: messageMatch.rect.top - viewport.top,
              scrollTop: scroller.scrollTop,
              windowSize,
            };
          }
        }
      }
      const fallbackId = firstVisible.row.dataset.minimapId ?? firstVisible.row.dataset.messageId;
      if (fallbackId) {
        return {
          pinned,
          messageId: fallbackId,
          anchorTarget: "minimap",
          offset: firstVisible.rect.top - viewport.top,
          scrollTop: scroller.scrollTop,
          windowSize,
        };
      }
    }
    return;
  }
  for (const [selector, anchorTarget] of [
    ["[data-message-id]", "message"],
    ["[data-minimap-id]", "minimap"],
  ] as const) {
    const rows = selector === "[data-minimap-id]"
      ? minimapRows
      : content.querySelectorAll<HTMLElement>(selector);
    const match = findFirstVisibleRow(rows, viewport);
    if (!match) continue;
    const { row, rect } = match;
    const messageId = anchorTarget === "message"
      ? (row.dataset.messageId ?? row.dataset.minimapId)
      : (row.dataset.minimapId ?? row.dataset.messageId);
    if (messageId) {
      return {
        pinned,
        messageId,
        anchorTarget,
        offset: rect.top - viewport.top,
        scrollTop: scroller.scrollTop,
        windowSize,
      };
    }
  }
}

/**
 * Resolve the DOM node a reading position anchored against.
 *
 * An assistant turn wrapper (`data-minimap-id`) shares its id with one of its
 * nested message nodes (`data-message-id`) at a different vertical offset.
 * Respect the attribute namespace recorded on capture so restoring a turn-level
 * anchor (e.g. while reading a long streaming thinking block whose sibling
 * message nodes are scrolled off-screen) never aligns against the wrong node.
 */
export function resolveTranscriptReadingRow(
  content: HTMLElement,
  position: Pick<TranscriptReadingPosition, "messageId" | "anchorTarget">,
): HTMLElement | null {
  if (!position.messageId) return null;
  const id = CSS.escape(position.messageId);
  if (position.anchorTarget === "minimap") {
    return content.querySelector<HTMLElement>(`[data-minimap-id="${id}"]`)
      ?? content.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
  }
  return content.querySelector<HTMLElement>(`[data-message-id="${id}"]`)
    ?? content.querySelector<HTMLElement>(`[data-minimap-id="${id}"]`);
}

/** Test the intended reading offset, before compensating a changed layout. */
export function isTranscriptReadingAnchorVisible(
  scroller: HTMLElement,
  content: HTMLElement,
  position: TranscriptReadingPosition,
): boolean {
  if (!transcriptHasLayout(scroller) || !position.messageId) return false;
  const height = resolveTranscriptReadingRow(content, position)?.getBoundingClientRect().height ?? 0;
  return height > 0 && position.offset < scroller.clientHeight && position.offset + height > 0;
}

/** Returns false until the bookmarked row is actually mounted. */
export function restoreTranscriptReadingPosition(
  scroller: HTMLElement,
  content: HTMLElement,
  position: TranscriptReadingPosition,
): boolean {
  if (!transcriptHasLayout(scroller)) return false;
  if (position.messageId) {
    const row = resolveTranscriptReadingRow(content, position);
    if (row) {
      const rect = row.getBoundingClientRect();
      if (rect.height > 0) {
        const delta = rect.top - scroller.getBoundingClientRect().top - position.offset;
        // Even assigning the same scrollTop interrupts native smooth travel.
        // Ignore subpixel rounding instead of repeatedly cancelling that input.
        if (Math.abs(delta) > 0.5) scroller.scrollTop += delta;
        return true;
      }
    }
  }
  // The anchored row is not mounted. A reveal mounts only a trailing slice of
  // history (lib/transcript-window.ts:23-28), so an older bookmark can point
  // at a row that is not in the DOM yet. The restore hook waits for the history
  // lookup to finish before applying this fallback; otherwise its alignment
  // deadline could abort a slow lookup.
  //
  // The bookmark already recorded the absolute offset it was taken at, so fall
  // back to it for an approximate position. `false` is reserved for a bookmark
  // with no usable offset at all, which only a never-laid-out pane produces.
  if (!Number.isFinite(position.scrollTop) || position.scrollTop < 0) return false;
  if (Math.abs(scroller.scrollTop - position.scrollTop) > 0.5) scroller.scrollTop = position.scrollTop;
  return true;
}
