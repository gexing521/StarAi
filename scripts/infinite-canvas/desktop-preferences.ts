import type { ModelChannel } from "@infinite-canvas/shared/channels";
import { normalizeGenerationOptions } from "./generation-options";
import type { AiConfig } from "../stores/use-config-store";

// Keep the upstream storage version readable by older builds. Once the new
// default is recorded, selecting Auto again must survive every restart.
export function restorePreferences(saved: unknown) {
  const state = saved as { config?: AiConfig; desktopQualityDefault?: boolean } | undefined;
  const config = state?.config;
  if (state?.desktopQualityDefault || config?.quality !== "auto") return config;
  const enabled = normalizeGenerationOptions(config.generationOptions).quality.some(item => item.value === "xhigh" && item.enabled);
  return enabled ? { ...config, quality: "xhigh" } : config;
}

// A previously saved StarAI group can contain an obsolete single-model list.
// Overlay the live catalog in memory, leaving user channels and keys alone.
let videos: string[] = [];
export function desktopChannels(channels: ModelChannel[], managed: ModelChannel): ModelChannel[] {
  const group = managed.groups[0];
  const models = [...group.models, ...videos.map(name => ({ name, capability: "video" as const, scriptId: "openai-video" }))];
  return [{ ...managed, groups: [{ ...group, models }] }, ...channels.filter(channel => channel.id !== managed.id)];
}

export function watchDesktopVideos(preferred: string, refresh: () => void) {
  window.addEventListener("message", event => {
    if (event.source !== window.parent || event.data?.type !== "starai:video-models") return;
    const models: unknown = event.data.models;
    if (!Array.isArray(models) || !models.every(id => typeof id === "string" && id)) return;
    const next = [...new Set<string>(models)];
    const index = next.indexOf(preferred);
    if (index > 0) next.unshift(...next.splice(index, 1));
    if (videos.length === next.length && videos.every((name, i) => name === next[i])) return;
    videos = next;
    refresh();
  });
  window.parent.postMessage("starai:video-models-ready", "*");
}
