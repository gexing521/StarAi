import {
  CANVAS_DEFAULT_MODELS, canvasVideoModels, imageGenerationBindings, isStarAiProviderId,
  STARAI_STUDIO_IMAGE_MODELS, STUDIO_VOICE_MODELS, type StudioTurnModels, type ThinkingLevel,
  defaultThinkingLevelForProvider, sessionThinkingMenuLevels, resolveSessionThinkingLevel, THINKING_LEVELS,
} from "@pi-desktop/shared";
import { thinkingProviderForModel } from "../chat/composer/model";
import { composerModelsForProvider } from "../../lib/composer-models";
import { providerDisplayName } from "../../lib/provider-display";
import { normalizeProjectPath } from "../../lib/sidebar-session-groups";
import type { AppState } from "../../stores/app-state";

export type Choices = Omit<StudioTurnModels, "providerId"> & { providerId?: string };
export type ChatRoute = Pick<StudioTurnModels, "providerId" | "modelId"> & {
  channel: string; levels: ThinkingLevel[]; defaultLevel: ThinkingLevel; tools?: boolean;
};

export function routeEffort(route: ChatRoute, level?: ThinkingLevel) {
  return resolveSessionThinkingLevel(level, route.levels, route.defaultLevel);
}
type Workspace = { path: string; models: Choices; sessionId?: string };
const key = "starai.studio.workspaces.v1";
const limit = 32;

function id(value: unknown, max = 256): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && value === value.trim()
    && !/\p{Cc}|:\/\//u.test(value);
}

export function preferences(value: Partial<Choices> | undefined): Choices {
  const defaults = CANVAS_DEFAULT_MODELS;
  const video = value?.video;
  return {
    image: STARAI_STUDIO_IMAGE_MODELS.find(model => model === value?.image) ?? defaults.image,
    video: id(video, 128) && canvasVideoModels([video]).length ? video : defaults.video,
    voice: STUDIO_VOICE_MODELS.find(model => model === value?.voice) ?? defaults.voice,
    modelId: id(value?.modelId) ? value.modelId : defaults.modelId,
    ...(value?.thinkingLevel && THINKING_LEVELS.includes(value.thinkingLevel) ? { thinkingLevel: value.thinkingLevel } : {}),
    ...(id(value?.modelId) && id(value?.providerId) ? { providerId: value.providerId } : {}),
  };
}

// A remembered path is only a hint. The session's host workspace still owns every read.
export function workspaces(storage?: Pick<Storage, "getItem" | "setItem">) {
  const db = () => storage ?? window.localStorage;
  function read(): Workspace[] {
    try {
      const raw = db().getItem(key);
      if (!raw || raw.length > 256 * 1024) return [];
      const list: unknown = JSON.parse(raw);
      if (!Array.isArray(list)) return [];
      return list.slice(0, limit).flatMap(row => id(row?.path, 4096) && /^(?:\/|[a-z]:[\\/])/i.test(row.path)
        ? [{ path: row.path, models: preferences(row.models), sessionId: id(row.sessionId) ? row.sessionId : undefined }] : []);
    } catch { return []; }
  }
  return {
    last: () => read()[0]?.path,
    find: (path: string) => read().find(row => row.path === normalizeProjectPath(path)),
    remember(path: string, models?: Choices, sessionId?: string) {
      const normalized = normalizeProjectPath(path);
      if (!normalized || !id(normalized, 4096)) return false;
      const rows = read();
      const saved = rows.find(row => row.path === normalized);
      const row = { path: normalized, models: preferences(models ?? saved?.models), sessionId: sessionId ?? saved?.sessionId };
      try {
        db().setItem(key, JSON.stringify([row, ...rows.filter(other => other.path !== normalized)].slice(0, limit)));
        return true;
      } catch { return false; }
    },
  };
}

export function chatRoutes({ providers, providerModels, settings }: Pick<AppState, "providers" | "providerModels" | "settings">) {
  const bindings = imageGenerationBindings(settings?.imageGenerationModels, settings?.imageGeneration);
  return providers.flatMap(provider => {
    if (!provider.enabled || !(provider.hasSecret || provider.authKind === "none" || provider.hasOauth)) return [];
    const catalog = providerModels[provider.id];
    const configured = { ...provider, models: provider.models.map(row => ({ ...row, thinkingLevels: row.thinkingLevels ?? [] })) };
    return composerModelsForProvider(configured, catalog, bindings).map(({ modelId, toolCall }) => {
      const binding = configured.models.find(row => row.id === modelId);
      const effective = thinkingProviderForModel(configured, modelId, catalog);
      const levels = sessionThinkingMenuLevels(effective?.supportedThinkingLevels);
      return { providerId: provider.id, modelId, channel: providerDisplayName(provider), tools: toolCall, levels,
        defaultLevel: resolveSessionThinkingLevel(binding?.defaultThinkingLevel, levels, defaultThinkingLevelForProvider(provider)) };
    });
  });
}

export function resolveChat(models: Choices, routes: ChatRoute[], preferred?: string) {
  const matches = routes.filter(route => route.modelId === models.modelId);
  if (models.providerId) return matches.find(route => route.providerId === models.providerId);
  return matches.find(route => route.providerId === preferred) ?? matches.find(route => isStarAiProviderId(route.providerId)) ?? matches[0];
}
