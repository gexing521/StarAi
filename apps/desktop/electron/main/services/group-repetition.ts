import type { UiMessage } from "@pi-desktop/shared";

/** Character trigram overlap at or above this ratio counts as a restatement. */
export const GROUP_REPETITION_SIMILARITY = 0.8;
/** Below this many normalized characters only an identical reply counts. */
const SHORT_REPLY_CHARS = 24;

/** Compare meaning-bearing characters only: case, spacing and punctuation do not make a reply new. */
function normalized(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function trigrams(text: string): Set<string> {
  const chars = [...text];
  const grams = new Set<string>();
  for (let i = 0; i + 3 <= chars.length; i++) grams.add(chars.slice(i, i + 3).join(""));
  return grams;
}

/** Jaccard similarity of two normalized replies, from 0 (unrelated) to 1 (the same). */
export function replySimilarity(a: string, b: string): number {
  const left = normalized(a);
  const right = normalized(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (Math.min([...left].length, [...right].length) < SHORT_REPLY_CHARS) return 0;
  const x = trigrams(left);
  const y = trigrams(right);
  let shared = 0;
  for (const gram of x) if (y.has(gram)) shared++;
  return shared / (x.size + y.size - shared);
}

/**
 * Whether a later discussion round only restated what this request already
 * heard, from the same member or a peer. Such a discussion has stalled (or
 * two members are echoing each other), so more rounds would spend turns
 * without adding anything. Only settled, successful replies are compared.
 */
export function repeatsEarlierReply(round: readonly (UiMessage | null)[], earlier: readonly UiMessage[]): boolean {
  const settled = (message: UiMessage | null | undefined): message is UiMessage =>
    message?.role === "assistant" && message.status === "complete" && Boolean(message.content.trim());
  const previous = earlier.filter(settled);
  return round.filter(settled).some((reply) =>
    previous.some((before) => replySimilarity(reply.content, before.content) >= GROUP_REPETITION_SIMILARITY));
}
