import { cumulativeDelta, streamingMessageIdentity, type AgentEventEnvelope, type UiMessage } from "@pi-desktop/shared";

export const GROUP_STREAM_INTERVAL_MS = 80;

/** Coalesce the member's independently replaceable reply and public summary.
 * Both projections are sanitized before diffing and again at settlement so the
 * last update need not wait for a timer. Neither is inferred from the other. */
export function groupTextStream(
  emit: (event: AgentEventEnvelope["event"]) => void,
  message: UiMessage,
  visible: (text: string) => string,
  visibleSummary: (summary: string) => string,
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
  let shownSummary = "";
  let latest = "";
  let summary = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const flush = () => {
    timer = undefined;
    if (closed) return;
    const next = visible(latest);
    const nextSummary = visibleSummary(summary);
    const { delta, reset } = cumulativeDelta(shown, next);
    const thinking = cumulativeDelta(shownSummary, nextSummary);
    if (!delta && !reset && !thinking.delta && !thinking.reset) return;
    shown = next;
    shownSummary = nextSummary;
    emit({
      type: "message_update", stream: "delta", message: identity,
      ...(delta ? { deltaText: delta } : {}), ...(reset ? { resetText: true } : {}),
      ...(thinking.delta ? { deltaThinking: thinking.delta } : {}), ...(thinking.reset ? { resetThinking: true } : {}),
    });
  };
  return {
    onText(text: string) {
      if (closed || typeof text !== "string") return;
      latest = text;
      timer ??= setTimeout(flush, GROUP_STREAM_INTERVAL_MS);
    },
    onThinking(text: string) {
      if (closed || typeof text !== "string") return;
      summary = text;
      timer ??= setTimeout(flush, GROUP_STREAM_INTERVAL_MS);
    },
    reset() {
      if (timer) clearTimeout(timer);
      latest = summary = "";
      flush();
    },
    text: () => visible(latest),
    thinking: () => visibleSummary(summary).trim(),
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}
