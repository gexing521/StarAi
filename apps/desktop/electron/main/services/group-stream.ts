import { cumulativeDelta, streamingMessageIdentity, type AgentEventEnvelope, type UiMessage } from "@pi-desktop/shared";

export const GROUP_STREAM_INTERVAL_MS = 80;

/**
 * Coalesce one member's cumulative reply text into throttled delta updates.
 * `visible` maps raw model text to what the settled row will show (redaction,
 * memory tags). A request that restarts (tool round, retry) or a transform
 * that rewrites earlier text replaces the visible text instead of appending.
 * The final settled message is still delivered by `message_end`.
 */
export function groupTextStream(
  emit: (event: AgentEventEnvelope["event"]) => void,
  message: UiMessage,
  visible: (text: string) => string = (text) => text,
  intervalMs = GROUP_STREAM_INTERVAL_MS,
) {
  // A renderer that missed message_start (reload, session switch) builds the
  // row from a delta, so each delta also names the member and its turn.
  const identity: UiMessage = {
    ...streamingMessageIdentity(message),
    ...(message.turnId ? { turnId: message.turnId } : {}),
    ...(message.senderEmployeeId ? { senderEmployeeId: message.senderEmployeeId } : {}),
    ...(message.senderSnapshot ? { senderSnapshot: message.senderSnapshot } : {}),
  };
  let shown = "";
  let latest = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const flush = () => {
    timer = undefined;
    if (closed) return;
    const next = visible(latest);
    const { delta, reset } = cumulativeDelta(shown, next);
    if (!delta && !reset) return;
    shown = next;
    emit({
      type: "message_update", stream: "delta", message: identity,
      ...(delta ? { deltaText: delta } : {}), ...(reset ? { resetText: true } : {}),
    });
  };
  return {
    onText(text: string) {
      if (closed || typeof text !== "string") return;
      latest = text;
      timer ??= setTimeout(flush, intervalMs);
    },
    /** Visible form of the latest cumulative text, including anything not yet flushed. */
    text: () => visible(latest),
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}
