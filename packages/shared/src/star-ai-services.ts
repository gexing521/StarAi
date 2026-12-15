/** Service order and channel classification used by the site's API key selector. */
export const STARAI_SERVICES = ["gpt", "claude", "gemini", "domestic", "grok", "media", "other"] as const;
/** Chat-capable services shown in the desktop model pickers (media routes run through built-in tools). */
export const STARAI_CHAT_SERVICES = ["gpt", "claude", "gemini", "domestic", "grok", "other"] as const;
export type StarAiService = (typeof STARAI_SERVICES)[number];

export function isStarAiService(value: unknown): value is StarAiService {
  return typeof value === "string" && (STARAI_SERVICES as readonly string[]).includes(value);
}

export function starAiGroupService(groupId: string): StarAiService {
  const name = groupId.toLowerCase();
  if (/生图|绘图|图像|视频|image|video|media/.test(name)) return "media";
  if (/claude|anthropic/.test(name)) return "claude";
  if (/gemini/.test(name)) return "gemini";
  if (/gpt|openai|codex/.test(name)) return "gpt";
  if (/grok|xai/.test(name)) return "grok";
  if (/deepseek|glm|kimi|qwen|doubao|minimax|国产|通义|智谱|豆包|文心|混元|hunyuan|ernie/.test(name)) return "domestic";
  return "other";
}

export function resolveStarAiGroupService(
  group: string | { id: string; service?: StarAiService | null },
): StarAiService {
  if (typeof group === "string") return starAiGroupService(group);
  return isStarAiService(group.service) ? group.service : starAiGroupService(group.id);
}

/** Canonical prefix of the default GPT channel; operators may append suffixes like "[推荐]" or "-高速". */
export const STARAI_DEFAULT_GPT_GROUP_PREFIX = "gpt顶级渠道";

export function isStarAiDefaultGptGroup(groupId: string): boolean {
  return groupId.trim().toLowerCase().includes(STARAI_DEFAULT_GPT_GROUP_PREFIX);
}

/**
 * Find the preferred GPT channel matching "gpt顶级渠道", tolerating arbitrary
 * suffixes (e.g. "gpt顶级渠道[推荐]", "gpt顶级渠道-Pro"). Exact match wins,
 * followed by prefix match, then substring match.
 */
export function findStarAiDefaultGptGroup<T extends { id: string }>(
  groups: readonly T[],
): T | undefined {
  const normalize = (id: string) => id.trim().toLowerCase();
  return (
    groups.find((group) => normalize(group.id) === STARAI_DEFAULT_GPT_GROUP_PREFIX)
    ?? groups.find((group) => normalize(group.id).startsWith(STARAI_DEFAULT_GPT_GROUP_PREFIX))
    ?? groups.find((group) => normalize(group.id).includes(STARAI_DEFAULT_GPT_GROUP_PREFIX))
  );
}

export function sortStarAiGroupsByRatio<T extends { ratio?: number | string }>(groups: readonly T[]): T[] {
  const rank = (group: T) => Number.isFinite(Number(group.ratio)) ? Number(group.ratio) : -Infinity;
  return [...groups].sort((a, b) => rank(a) === rank(b) ? 0 : rank(b) - rank(a));
}
