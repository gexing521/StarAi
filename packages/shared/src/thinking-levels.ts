import {
  SESSION_THINKING_LEVELS,
  THINKING_LEVELS,
  type SessionThinkingLevel,
  type ThinkingLevel,
} from "./types.js";
import { isStarAiProviderId } from "./types/providers.js";
import { resolveStarAiGroupService, type StarAiService } from "./star-ai-services.js";

export function isSessionThinkingLevel(value: unknown): value is SessionThinkingLevel {
  return typeof value === "string" && (SESSION_THINKING_LEVELS as readonly string[]).includes(value);
}

/** Map omit onto bookkeeping `off` for APIs that only accept canonical levels. */
export function canonicalThinkingLevel(level: SessionThinkingLevel): ThinkingLevel {
  return level === "omit" ? "off" : level;
}

/** Only enabled reasoning efforts are selectable in a chat. */
export function sessionThinkingMenuLevels(
  available: readonly ThinkingLevel[] | undefined,
): ThinkingLevel[] {
  return available?.filter((level) => level !== "off") ?? [];
}

export const bindingDefaultThinkingMenuLevels = sessionThinkingMenuLevels;

/** Older sessions may store off or omit. Resolve them using the same default as a new chat. */
export function resolveSessionThinkingLevel(
  stored: SessionThinkingLevel | null | undefined,
  available: readonly ThinkingLevel[] | undefined,
  fallbackDefault: ThinkingLevel = DEFAULT_THINKING_LEVEL,
): ThinkingLevel {
  const requested = !stored || stored === "off" || stored === "omit" ? fallbackDefault : stored;
  return nearestSupportedThinkingLevel(requested, sessionThinkingMenuLevels(available));
}

export function resolveBindingDefaultThinkingLevel(
  stored: SessionThinkingLevel | null | undefined,
  enabled: readonly ThinkingLevel[] | undefined,
): ThinkingLevel | null {
  return enabled?.length ? resolveSessionThinkingLevel(stored, enabled) : null;
}

export function highestSupportedThinkingLevel(
  levels: readonly ThinkingLevel[] | undefined,
): ThinkingLevel {
  const supported = new Set(levels ?? []);
  for (let index = THINKING_LEVELS.length - 1; index >= 0; index -= 1) {
    const level = THINKING_LEVELS[index];
    if (supported.has(level)) return level;
  }
  return "off";
}

/** Binding fields that seed a new draft or session thinking level. */
export type ThinkingLevelBindingSource = {
  thinkingLevels?: readonly ThinkingLevel[] | null;
  defaultThinkingLevel?: SessionThinkingLevel | null;
};

/**
 * Clamp a requested level onto an enabled ladder with the canonical
 * nearest-supported rule: walk up first, then down, then `off`.
 */
export function nearestSupportedThinkingLevel(
  requested: ThinkingLevel,
  levels: readonly ThinkingLevel[] | undefined,
): ThinkingLevel {
  const supported = new Set(levels ?? []);
  if (supported.size === 0) return "off";
  if (supported.has(requested)) return requested;
  const requestedIndex = THINKING_LEVELS.indexOf(requested);
  for (let index = requestedIndex; index < THINKING_LEVELS.length; index += 1) {
    const candidate = THINKING_LEVELS[index];
    if (supported.has(candidate)) return candidate;
  }
  for (let index = requestedIndex - 1; index >= 0; index -= 1) {
    const candidate = THINKING_LEVELS[index];
    if (supported.has(candidate)) return candidate;
  }
  return "off";
}

export const DEFAULT_THINKING_LEVEL: ThinkingLevel = "high";
/** Employee preferences are clamped to the chosen model at launch, not at creation. */
export const DEFAULT_EMPLOYEE_THINKING_LEVEL = "max" as const;

export type DefaultThinkingProviderTarget = {
  id?: string | null;
  name?: string | null;
  starAiGroup?: {
    id?: string | null;
    service?: StarAiService | null;
    defaultThinkingLevel?: SessionThinkingLevel | null;
  } | null;
};

/**
 * Default thinking level for a provider when no explicit model/session override
 * is set. Relay-pushed group defaults take precedence when configured; otherwise
 * StarAI domestic groups default to `max`, and all other groups/providers default to `high`.
 */
export function defaultThinkingLevelForProvider(
  provider?: DefaultThinkingProviderTarget | null,
): ThinkingLevel {
  const groupId = provider?.starAiGroup?.id ?? provider?.name;
  if (
    isStarAiProviderId(provider?.id ?? undefined) &&
    typeof groupId === "string"
  ) {
    const pushed = provider?.starAiGroup?.defaultThinkingLevel;
    if (pushed && pushed !== "omit" && (THINKING_LEVELS as readonly string[]).includes(pushed)) {
      return pushed as ThinkingLevel;
    }
    const service = resolveStarAiGroupService({
      id: groupId,
      service: provider?.starAiGroup?.service,
    });
    if (service === "domestic") return "max";
  }
  return DEFAULT_THINKING_LEVEL;
}

/** Use a model's configured effort, falling back to `fallbackDefault` on its enabled ladder. */
export function initialThinkingLevelForBinding(
  binding: ThinkingLevelBindingSource | null | undefined,
  fallbackLevels?: readonly ThinkingLevel[],
  fallbackDefault: ThinkingLevel = DEFAULT_THINKING_LEVEL,
): SessionThinkingLevel {
  return resolveSessionThinkingLevel(
    binding?.defaultThinkingLevel,
    binding?.thinkingLevels ?? fallbackLevels,
    fallbackDefault,
  );
}

/**
 * Thinking level for a model absent from the catalog.
 *
 * An explicit binding default still wins; otherwise default to `fallbackDefault`
 * (clamped to the enabled ladder).
 */
export function initialThinkingLevelForUnmatchedModel(
  binding: ThinkingLevelBindingSource | null | undefined,
  fallbackLevels?: readonly ThinkingLevel[],
  fallbackDefault: ThinkingLevel = DEFAULT_THINKING_LEVEL,
): SessionThinkingLevel {
  // An empty generic seed is not an explicit restriction. The same effective
  // ladder is used by Composer and runtime; non-empty bindings still win.
  return initialThinkingLevelForBinding({
    ...binding,
    thinkingLevels: binding?.thinkingLevels?.length
      ? binding.thinkingLevels
      : THINKING_LEVELS,
  }, fallbackLevels, fallbackDefault);
}

/** Published record a thinking-level candidate list can be derived from. */
export type PublishedThinkingSource = {
  reasoning?: boolean;
  supportedThinkingLevels?: readonly ThinkingLevel[];
  thinkingLevelMap?: Partial<Record<ThinkingLevel, string | null>>;
};

/**
 * Levels a model actually publishes, in canonical order.
 *
 * The list represents the levels published by the catalog. Settings uses it to
 * seed known-model bindings and explain the catalog baseline; it is not a gate
 * on explicit levels a user configures for a proxy or newly released model.
 */
export function publishedThinkingLevels(
  model?: PublishedThinkingSource | null,
): ThinkingLevel[] {
  if (!model) return [];
  // ADR 0114: no published reasoning support is an empty list, never a token
  // `off` entry.
  // Capability projections spell a non-reasoning model as `["off"]`, which would
  // otherwise surface as one enableable level.
  if (model.reasoning === false) return [];
  const published = new Set<ThinkingLevel>(model.supportedThinkingLevels ?? []);
  if (published.size === 0 && model.thinkingLevelMap) {
    for (const [level, value] of Object.entries(model.thinkingLevelMap)) {
      if (value !== null && value !== undefined) published.add(level as ThinkingLevel);
    }
  }
  if (published.size === 0) {
    return model.reasoning === true ? ["low", "medium", "high"] : [];
  }
  return THINKING_LEVELS.filter((level) => published.has(level));
}
