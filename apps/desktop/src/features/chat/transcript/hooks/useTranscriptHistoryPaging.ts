import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  captureTranscriptReadingPosition,
  isTranscriptReadingAnchorVisible,
  resolveTranscriptReadingRow,
  restoreTranscriptReadingPosition,
  type TranscriptReadingPosition,
} from "../../../../lib/transcript-reading-position";
import {
  captureTranscriptTextAnchor,
  resolveTranscriptTextAnchor,
  transcriptReaderMovement,
  type TranscriptTextAnchor,
} from "../../../../lib/transcript-reading-anchor";

type Hold = {
  position: TranscriptReadingPosition;
  row?: HTMLElement | null;
  rowHeight: number;
  point?: TranscriptTextAnchor;
  pointHeight: number;
  pointDirty?: boolean;
  settled: boolean;
  stableFrames: number;
  page: boolean;
  windowSize: number;
  sourceHead?: string;
  alignedHead?: string;
  height: number;
  top: number;
  viewport: number;
  scroller: HTMLDivElement;
};

const TEXT_ANCHOR_SETTLE_MS = 90;

const layoutChanged = (held: Hold, sourceHead: string | undefined) =>
  held.height !== held.scroller.scrollHeight || held.viewport !== held.scroller.clientHeight ||
  held.alignedHead !== sourceHead;

function contentPoint(scroller: HTMLElement, content: HTMLElement, position: TranscriptReadingPosition, row?: HTMLElement | null) {
  return captureTranscriptTextAnchor(scroller, row ?? resolveTranscriptReadingRow(content, position));
}

/** Single-flight page IO and pre-paint anchoring follow the reader's newest
 * position without blocking input. Cancelled IO cannot acquire a newer target. */
export function useTranscriptHistoryPaging({ scrollRef, contentRef, visible, sourceHead, canRetain, onStart, onPosition, onSettled }: {
  scrollRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  visible: boolean;
  sourceHead: string | undefined;
  canRetain: (paging: boolean) => boolean;
  onStart: () => void;
  onPosition: (top: number) => void;
  onSettled: () => void;
}) {
  const holdRef = useRef<Hold | null>(null);
  // Request ownership ends after settlement; reading ownership lasts until
  // explicit navigation, follow, hide, or unmount takes the viewport back.
  const readingRef = useRef<Hold | null>(null);
  const inFlightRef = useRef(false);
  const frameRef = useRef(0);
  const pointSettleTimerRef = useRef(0);
  const autoBlockedRef = useRef(false);
  const latencyRef = useRef(250);
  const readLatency = useCallback(() => latencyRef.current, []);
  const sourceHeadRef = useRef(sourceHead);
  sourceHeadRef.current = sourceHead;
  const retry = useCallback(() => { autoBlockedRef.current = false; }, []);
  const [phase, setPhase] = useState<"idle" | "mount" | "page">("idle");
  const [, refresh] = useState(0);
  const callbacks = useRef({ canRetain, onStart, onPosition, onSettled });
  callbacks.current = { canRetain, onStart, onPosition, onSettled };
  const readingHold = useCallback(() => {
    if (!callbacks.current.canRetain(holdRef.current !== null)) {
      readingRef.current = null;
      return null;
    }
    if (holdRef.current) return holdRef.current;
    return readingRef.current;
  }, []);

  const clearPointSettleTimer = useCallback(() => {
    if (pointSettleTimerRef.current) {
      window.clearTimeout(pointSettleTimerRef.current);
      pointSettleTimerRef.current = 0;
    }
  }, []);

  const scheduleTextAnchorCapture = useCallback(() => {
    clearPointSettleTimer();
    pointSettleTimerRef.current = window.setTimeout(() => {
      pointSettleTimerRef.current = 0;
      const held = readingHold();
      const scroller = scrollRef.current;
      const content = contentRef.current;
      if (!held || !held.pointDirty || !scroller || !content) return;
      if (layoutChanged(held, sourceHeadRef.current)) return;
      const row = held.row?.isConnected ? held.row : resolveTranscriptReadingRow(content, held.position);
      held.row = row;
      held.point = contentPoint(scroller, content, held.position, row);
      held.pointHeight = held.point ? 20 : 0;
      held.pointDirty = false;
    }, TEXT_ANCHOR_SETTLE_MS);
  }, [clearPointSettleTimer, contentRef, readingHold, scrollRef]);

  const dropHold = useCallback(() => {
    holdRef.current = null;
    readingRef.current = null;
    clearPointSettleTimer();
    cancelAnimationFrame(frameRef.current);
    frameRef.current = 0;
  }, [clearPointSettleTimer]);
  const cancel = useCallback(() => {
    dropHold();
    setPhase("idle");
  }, [dropHold]);
  const captureHold = useCallback((windowSize: number, page = false, immediatePoint = false): Hold | null => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!scroller || !content) return null;
    const position = captureTranscriptReadingPosition(scroller, content, false, windowSize)
      ?? { pinned: false, offset: 0, scrollTop: scroller.scrollTop, windowSize };
    const row = resolveTranscriptReadingRow(content, position);
    const rowHeight = row ? row.getBoundingClientRect().height : 0;
    const point = immediatePoint ? contentPoint(scroller, content, position, row) : undefined;
    const held: Hold = {
      position,
      row,
      rowHeight,
      point,
      pointHeight: point ? 20 : 0,
      pointDirty: !immediatePoint,
      settled: false,
      stableFrames: 0,
      page,
      windowSize,
      sourceHead: sourceHeadRef.current,
      alignedHead: sourceHeadRef.current,
      height: scroller.scrollHeight,
      top: scroller.scrollTop,
      viewport: scroller.clientHeight,
      scroller,
    };
    if (!immediatePoint) scheduleTextAnchorCapture();
    return held;
  }, [contentRef, scheduleTextAnchorCapture, scrollRef]);
  const isHeld = useCallback(() => holdRef.current !== null, []);
  const track = useCallback((windowSize = 0) => {
    let held = readingHold();
    if (!held && callbacks.current.canRetain(false)) {
      held = captureHold(windowSize);
      readingRef.current = held;
    }
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!held || !scroller || !content) return;
    // Retain the same readable message across a gesture. Switching immediately
    // to a newly exposed, estimated row lets its late layout move the text away.
    const movement = transcriptReaderMovement(held.top, scroller.scrollTop, scroller.scrollHeight, scroller.clientHeight);
    held.position = { ...held.position, offset: held.position.offset - movement, scrollTop: scroller.scrollTop };
    if (held.point) held.point.offset -= movement;
    const changed = layoutChanged(held, sourceHeadRef.current);
    const paging = holdRef.current !== null;
    if (!changed) {
      const rowVisible = held.row?.isConnected && held.rowHeight > 0
        ? held.position.offset < scroller.clientHeight && held.position.offset + held.rowHeight > 0
        : isTranscriptReadingAnchorVisible(scroller, content, held.position);
      if (!rowVisible) {
        const position = captureTranscriptReadingPosition(scroller, content, false, held.windowSize);
        if (position) {
          held.position = position;
          const nextRow = resolveTranscriptReadingRow(content, position);
          held.row = nextRow;
          held.rowHeight = nextRow ? nextRow.getBoundingClientRect().height : 0;
          if (paging) {
            held.point = contentPoint(scroller, content, position, nextRow);
            held.pointHeight = held.point ? 20 : 0;
            held.pointDirty = false;
          } else {
            held.point = undefined;
            held.pointHeight = 0;
            held.pointDirty = true;
            scheduleTextAnchorCapture();
          }
        }
      } else if (paging) {
        const row = held.row?.isConnected ? held.row : resolveTranscriptReadingRow(content, held.position);
        const rect = held.point && resolveTranscriptTextAnchor(row, held.point);
        if (!held.point || (rect &&
          (held.point.offset >= scroller.clientHeight || held.point.offset + rect.height <= 0))) {
          held.point = contentPoint(scroller, content, held.position, row);
          held.pointHeight = held.point ? 20 : 0;
          held.pointDirty = false;
        } else if (rect) {
          held.pointHeight = rect.height;
        }
      } else if (
        !held.point ||
        held.point.offset >= scroller.clientHeight ||
        held.point.offset + Math.max(held.pointHeight, 1) <= 0
      ) {
        // Avoid walking text nodes and probing character rects on every 120Hz
        // scroll event; row-level anchoring stays exact during motion and the
        // character anchor recaptures once scrolling settles.
        held.point = undefined;
        held.pointHeight = 0;
        held.pointDirty = true;
        scheduleTextAnchorCapture();
      }
    }
    held.top = scroller.scrollTop;
    // Share this sample with the pane bookmark. A pending geometry repair
    // owns an intended offset, not necessarily a visible one yet.
    return held.position.messageId && !changed ? held.position : undefined;
  }, [captureHold, contentRef, readingHold, scheduleTextAnchorCapture, scrollRef]);
  const restore = useCallback((force = false) => {
    const held = readingHold();
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!held || !scroller || !content) return false;
    const changed = layoutChanged(held, sourceHeadRef.current);
    // Input handlers call restore() to settle pending geometry clamps before
    // applying a gesture. When no paging hold is active and layout dimensions
    // have not changed, skip all DOM reads so wheel/touch stays off the main
    // thread's layout path.
    if (!force && !holdRef.current && !changed) return false;
    track();
    const before = scroller.scrollTop;
    const row = held.row?.isConnected ? held.row : resolveTranscriptReadingRow(content, held.position);
    held.row = row;
    const scrollerTop = scroller.getBoundingClientRect().top;
    const rowRect = row ? row.getBoundingClientRect() : null;
    const rect = held.point && resolveTranscriptTextAnchor(row, held.point);
    if (held.point && rect) {
      const delta = rect.top - scrollerTop - held.point.offset;
      const target = scroller.scrollTop + delta;
      if (Math.abs(delta) > 0.5) scroller.scrollTop = target;
      // A physically unreachable text offset must not cause repeated writes.
      if (target < 0 || target > scroller.scrollHeight - scroller.clientHeight) {
        held.point.offset += target - scroller.scrollTop;
      }
      held.pointHeight = rect.height;
    } else {
      restoreTranscriptReadingPosition(scroller, content, held.position);
      if (holdRef.current) {
        held.point = contentPoint(scroller, content, held.position, row);
        held.pointHeight = held.point ? 20 : 0;
        held.pointDirty = false;
      } else {
        held.pointDirty = true;
        scheduleTextAnchorCapture();
      }
    }
    const appliedDelta = scroller.scrollTop - before;
    if (rowRect && rowRect.height > 0) {
      held.rowHeight = rowRect.height;
      held.position = {
        ...held.position,
        offset: rowRect.top - scrollerTop - appliedDelta,
        scrollTop: scroller.scrollTop,
      };
    } else {
      held.rowHeight = 0;
      held.position = { ...held.position, scrollTop: scroller.scrollTop };
    }
    held.height = scroller.scrollHeight;
    held.viewport = scroller.clientHeight;
    held.alignedHead = sourceHeadRef.current;
    held.top = scroller.scrollTop;
    const moved = Math.abs(appliedDelta) > 0.5;
    if (Math.abs(appliedDelta) > 1) held.stableFrames = 0;
    if (moved) callbacks.current.onPosition(scroller.scrollTop);
    return changed || moved;
  }, [contentRef, readingHold, scheduleTextAnchorCapture, scrollRef, track]);

  const run = useCallback((action: () => void | Promise<void>, windowSize: number, page = false) => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (holdRef.current || inFlightRef.current || autoBlockedRef.current || !scroller || !content) return;
    const hold = captureHold(windowSize, page, true);
    if (!hold) return;
    holdRef.current = hold; // Synchronous: two scroll events cannot start two pages.
    inFlightRef.current = true;
    callbacks.current.onStart();
    setPhase(page ? "page" : "mount");
    const startedAt = performance.now();
    const finish = () => {
      inFlightRef.current = false;
      if (holdRef.current !== hold) return;
      if (page) latencyRef.current = Math.min(2000, Math.max(latencyRef.current * 0.75, performance.now() - startedAt));
      hold.settled = true;
      // IO resolution is not a DOM commit. Render current history rather than
      // consuming an anchor on messages.length while deferred rows are stale.
      refresh(value => value + 1);
    };
    try {
      const result = action();
      void Promise.resolve(result).then(finish, (error: unknown) => {
        if (holdRef.current === hold) autoBlockedRef.current = true;
        finish();
        console.error("Transcript history page failed", error);
      });
    } catch (error) {
      if (holdRef.current === hold) autoBlockedRef.current = true;
      finish();
      console.error("Transcript history page failed", error);
    }
  }, [captureHold, contentRef, scrollRef]);

  // Correct React commits synchronously, before paint, not on raw source length.
  useLayoutEffect(() => {
    if (!visible) { cancel(); return; }
    restore(true);
    const hold = holdRef.current;
    if (!hold?.settled) return;
    if (frameRef.current) return;
    const align = () => {
      frameRef.current = 0;
      if (holdRef.current !== hold) return;
      const scroller = scrollRef.current;
      if (!scroller) return;
      const before = scroller.scrollTop;
      restore(true);
      const changed = Math.abs(scroller.scrollTop - before) > 1;
      hold.stableFrames = hold.settled && !changed ? hold.stableFrames + 1 : 0;
      if (hold.stableFrames >= 3) {
        // A failed/empty read must not loop at an unchanged visible boundary.
        if (hold.page && hold.sourceHead === sourceHeadRef.current) autoBlockedRef.current = true;
        dropHold();
        readingRef.current = hold;
        setPhase("idle");
        callbacks.current.onSettled();
        return;
      }
      frameRef.current = requestAnimationFrame(align);
    };
    frameRef.current = requestAnimationFrame(align);
  });

  // content-visibility estimates and late row measurements can change after a
  // layout effect. ResizeObserver runs before paint; a queued rAF alone is late.
  useLayoutEffect(() => {
    const content = contentRef.current;
    const scroller = scrollRef.current;
    if (!visible || !content || !scroller) return;
    const observer = new ResizeObserver(() => {
      const held = readingHold();
      if (!held) return;
      const before = scroller.scrollTop;
      restore(true);
      if (Math.abs(scroller.scrollTop - before) > 1) held.stableFrames = 0;
    });
    observer.observe(content, { box: "border-box" });
    observer.observe(scroller, { box: "border-box" });
    // A balanced pair of resizes can leave the total unchanged. Keep row
    // observation, but register only changed subtrees, never rescan the whole
    // transcript on a tail update. Observe moves in final DOM order.
    const selector = "[data-message-id], [data-minimap-id]";
    // Message and minimap anchors never live inside leaf content subtrees;
    // skip streaming Markdown, Shiki spans, and recycled preview churn early.
    const leafSubtree = ".prose-chat, .code-block, .message-actions, .message-user-text, .mermaid-block, .markdown-table, .generated-images, .generated-videos, .generated-audios";
    const sync = (node: Node) => {
      if (!(node instanceof HTMLElement)) return;
      const watch = (row: HTMLElement) => {
        if (content.contains(row)) observer.observe(row, { box: "border-box" });
        else observer.unobserve(row);
      };
      if (node.matches(selector)) watch(node);
      if (node.childElementCount) node.querySelectorAll<HTMLElement>(selector).forEach(watch);
    };
    sync(content);
    const changes = new MutationObserver(records => {
      for (const record of records) {
        if (record.target instanceof HTMLElement && record.target.closest(leafSubtree)) continue;
        record.removedNodes.forEach(sync);
        record.addedNodes.forEach(sync);
      }
    });
    changes.observe(content, { childList: true, subtree: true });
    return () => {
      changes.disconnect();
      observer.disconnect();
    };
  }, [contentRef, readingHold, restore, scrollRef, visible]);

  useLayoutEffect(() => () => dropHold(), [dropHold]);

  return { loadingOlder: phase === "page", pending: phase !== "idle", run, restore, isHeld, track, cancel, retry, readLatency };
}
