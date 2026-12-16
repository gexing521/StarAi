export type StudioVideoModel = {
  model: string;
  description: string;
  min_seconds: number;
  max_seconds: number;
  default_seconds: number;
  min_images: number;
  max_images: number;
  max_videos: number;
  max_audio: number;
  resolutions: string[];
  ratios: string[];
  billing_mode: "per-second" | "per-request";
  prices: Record<string, number>;
};

const bounded = (n: unknown, min: number, max: number): n is number =>
  typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;
function dimensions(value: unknown, format: RegExp): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 16 &&
    value.every((s) => typeof s === "string" && format.test(s)) && new Set(value).size === value.length;
}

// Missing means an older relay. Never turn a published empty or malformed list
// into permission to use a model that has been withdrawn.
export function parseStudioVideoModels(raw: unknown): StudioVideoModel[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > 80) return [];
  const result: StudioVideoModel[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const { model, description, min_seconds, max_seconds, default_seconds, min_images, max_images,
      max_videos, max_audio, resolutions, ratios, prices, billing_mode } = item;
    if (typeof model !== "string" || model.length > 128 || !model.trim() || model !== model.trim() || /\p{Cc}/u.test(model) ||
      result.some((entry) => entry.model === model) || !bounded(min_seconds, 1, 45) || !bounded(max_seconds, min_seconds, 45) ||
      !bounded(default_seconds, min_seconds, max_seconds) || !bounded(min_images, 0, 50) || !bounded(max_images, min_images, 50) ||
      !bounded(max_videos, 0, 10) || !bounded(max_audio, 0, 10) || !dimensions(resolutions, /^\d{3,4}p$/) ||
      !dimensions(ratios, /^\d{1,3}:\d{1,3}$/) || !["per-second", "per-request"].includes(billing_mode) ||
      !prices || !resolutions.every((res) => Number.isFinite(prices[res]) && prices[res] >= 0)) continue;
    result.push({ model, description: typeof description === "string" ? description.slice(0, 1500) : "",
      min_seconds, max_seconds, default_seconds, min_images, max_images, max_videos, max_audio, resolutions, ratios,
      billing_mode, prices: Object.fromEntries(resolutions.map((res) => [res, prices[res]])) });
  }
  return result;
}
