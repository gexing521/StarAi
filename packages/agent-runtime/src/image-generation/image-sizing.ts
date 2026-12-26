import {
  isStarAiProviderId,
  STARAI_DEFAULT_IMAGE_RESOLUTION,
  STARAI_STUDIO_ASPECT_RATIOS,
  STARAI_STUDIO_IMAGE_MODELS,
  type ImageGenerationItem,
  type ImageResolution,
} from "@pi-desktop/shared";
import type { ImagesOptions } from "@earendil-works/pi-ai";
import type { ImageBinding } from "./binding.js";
import { imageError } from "./download.js";

/** The StarAI Images API uses quality for the tier and size for the aspect ratio. */
function usesStarAiSizing({ accountId, model }: ImageBinding): boolean {
  if (!STARAI_STUDIO_IMAGE_MODELS.some(id => id === model.id)) return false;
  if (isStarAiProviderId(accountId)) return true;
  const host = URL.parse(model.baseUrl)?.hostname;
  return host === "starlinkaisite.com" || host === "starailink.top";
}

/** OpenAI Images accepts pixel dimensions. Keep each edge aligned to 16 pixels. */
function pixelSize(resolution: ImageResolution, ratio: string): string {
  if (!STARAI_STUDIO_ASPECT_RATIOS.some(value => value === ratio)) throw imageError("IMAGE_ASPECT_RATIO_UNSUPPORTED");
  const [w, h] = ratio.split(":").map(Number);
  const long = resolution === "4K" && w !== h ? 3840 : Number(resolution[0]) * 1024;
  const short = Math.round(long * Math.min(w!, h!) / Math.max(w!, h!) / 16) * 16;
  return w! >= h! ? `${long}x${short}` : `${short}x${long}`;
}

/** Never put per-image options on a shared binding. Two workers may use different tiers. */
export function imageSizing(binding: ImageBinding, item: ImageGenerationItem): {
  resolution?: ImageResolution;
  options: Pick<ImagesOptions, "metadata" | "onPayload">;
} {
  const { aspectRatio, resolution } = item;
  if (binding.model.api === "openrouter-images") {
    if (!resolution && !aspectRatio) return { options: {} };
    const image_config = {
      ...(resolution ? { image_size: resolution } : {}),
      ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}),
    };
    return { resolution, options: { onPayload: payload => ({ ...payload as object, image_config }) } };
  }
  const starAi = usesStarAiSizing(binding);
  const tier = resolution ?? (starAi ? STARAI_DEFAULT_IMAGE_RESOLUTION : undefined);
  if (!tier) return { options: {} };
  const ratio = aspectRatio ?? "1:1";
  const size = starAi ? ratio : pixelSize(tier, ratio);
  return { resolution: tier, options: { metadata: { size, resolution: tier, ...(starAi ? { quality: tier } : {}) } } };
}
