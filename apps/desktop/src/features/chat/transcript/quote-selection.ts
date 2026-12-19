import { texClipboardPayload } from "../../../lib/selection-tex";

/** Capture before the context menu takes focus. Copy may span rows; Quote must not. */
export function selectedMessageText(row: HTMLElement, target: EventTarget | null): string {
  const live = row.ownerDocument.getSelection();
  if (!live || live.isCollapsed || live.rangeCount !== 1 || !(target instanceof Element)) return "";
  const bubble = target.closest(".message-bubble");
  if (!bubble || !row.contains(bubble)) return "";
  const body = bubble.querySelector(".message-user-text, .prose-chat");
  if (!body) return "";
  const range = live.getRangeAt(0);
  if (!body.contains(range.startContainer) || !body.contains(range.endContainer)) return "";
  const controls = body.querySelectorAll("button, [role=toolbar], [aria-hidden=true]:not(.katex-html)");
  if ([...controls].some(control => range.intersectsNode(control))) {
    const fragment = range.cloneContents();
    fragment.querySelectorAll("button, [role=toolbar], [aria-hidden=true]").forEach(node => node.remove());
    return fragment.textContent?.trim() ?? "";
  }
  return (texClipboardPayload(live) ?? live.toString()).trim();
}
