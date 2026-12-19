import { addUsage, type GroupRunState, type MessageUsage } from "@pi-desktop/shared";

/** Finish running speakers, but check the same live meter before each new decision or dispatch. */
export function groupTokenBudget(read: () => GroupRunState, publish: (patch: Partial<GroupRunState>) => void) {
  const overTokenBudget = () => {
    const { tokensUsed, maxRunTokens } = read();
    return Boolean(maxRunTokens && (tokensUsed ?? 0) >= maxRunTokens);
  };
  const spend = (usage?: MessageUsage) => {
    const { maxRunTokens, tokensUsed } = read();
    if (maxRunTokens && usage?.totalTokens) publish({ tokensUsed: (tokensUsed ?? 0) + usage.totalTokens });
  };
  const stopForTokens = () => {
    if (!overTokenBudget()) return false;
    publish({ notice: "tokenLimit", queuedSpeakerIds: [] });
    return true;
  };
  return { spend, overTokenBudget, stopForTokens };
}

/**
 * Meter one group completion against the per-message token budget. A provider
 * bills every physical attempt, so a failed, stopped or retried request spends
 * what it reported even though no reply is stored for it.
 */
export async function meteredGroupCompletion<T extends { usage?: MessageUsage }>(
  spend: ((usage: MessageUsage | undefined) => void) | undefined,
  run: (onUsage: (usage: MessageUsage) => void) => Promise<T>,
): Promise<T> {
  let observed: MessageUsage | undefined;
  let total: MessageUsage | undefined;
  try {
    const result = await run((usage) => { observed = addUsage(observed, usage); });
    // A settled request reports the sum of its attempts; fall back to what was observed.
    total = result.usage ?? observed;
    return result;
  } catch (error) {
    total = observed;
    throw error;
  } finally {
    if (total) spend?.(total);
  }
}
