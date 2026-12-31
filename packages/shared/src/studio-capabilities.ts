import { canvasVideoModels, STARAI_STUDIO_ASPECT_RATIOS, type StudioVideoModel } from "./video-generation.js";

export type CanvasVideoProfile = Pick<StudioVideoModel, "model" | "min_images" | "max_images" | "max_audio" | "max_videos" |
  "min_seconds" | "max_seconds" | "default_seconds" | "ratios" | "resolutions"> & Partial<Pick<StudioVideoModel, "billing_mode" | "prices">>;

export function formatStarAiMediaPrice(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "¥0.00";
  if (amount < 0.0001) return "<¥0.0001";
  return `¥${new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(amount)}`;
}

/** Only expose controls that both the active account and the desktop transport accept. */
export function canvasVideoProfiles(rows: readonly StudioVideoModel[] = []): CanvasVideoProfile[] {
  return rows.flatMap(row => {
    const { model, default_seconds, billing_mode, prices } = row;
    if (!canvasVideoModels([model]).length) return [];
    const grok = model === "grok-imagine-video-1.5（按次）" || model === "grok-imagine-video-1.5";
    const firstFrame = model === "gk-video-3.5-lk";
    const ratios = row.ratios.filter(ratio => STARAI_STUDIO_ASPECT_RATIOS.some(r => r === ratio)
      && (!grok || ["16:9", "9:16", "1:1"].includes(ratio)));
    const resolutions = row.resolutions.filter(resolution => !grok || resolution === "720p");
    const min_images = Math.max(row.min_images, firstFrame || model === "minimax_h3_480p" ? 1 : 0);
    const max_images = Math.min(row.max_images, firstFrame ? 1 : grok ? 7 : 50);
    const min_seconds = Math.max(row.min_seconds, grok ? 4 : 1);
    const max_seconds = Math.min(row.max_seconds, grok ? 15 : 45);
    if (!ratios.length || !resolutions.length || min_images > max_images || default_seconds < min_seconds || default_seconds > max_seconds) return [];
    return [{ model, min_images, max_images, min_seconds, max_seconds, default_seconds, resolutions, ratios,
      max_audio: grok || firstFrame ? 0 : row.max_audio ?? 0, max_videos: grok || firstFrame ? 0 : row.max_videos ?? 0,
      ...(billing_mode ? { billing_mode } : {}), ...(prices ? { prices } : {}) }];
  });
}
