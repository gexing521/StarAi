import { formatStarAiMediaPrice, MAX_IMAGE_REFERENCES, type CanvasVideoProfile } from "@pi-desktop/shared";
import i18n from "i18next";

export function videoSummary(row: CanvasVideoProfile) {
  const range = (a: number, b: number) => a === b ? String(a) : `${a}–${b}`;
  const defaultRes = row.resolutions[0];
  const unitPrice = defaultRes && row.prices ? row.prices[defaultRes] : undefined;
  const priceLabel = typeof unitPrice === "number" && Number.isFinite(unitPrice)
    ? i18n.t(row.billing_mode === "per-request" ? "drama.perRequest" : "drama.perSecond", {
        price: formatStarAiMediaPrice(unitPrice),
      })
    : undefined;
  return [i18n.t("drama.picker.images", { n: range(row.min_images, row.max_images) }),
    i18n.t("drama.picker.duration", { n: range(row.min_seconds, row.max_seconds) }),
    row.max_videos && i18n.t("drama.picker.clips", { n: range(0, row.max_videos) }),
    row.max_audio && i18n.t("drama.picker.audio", { n: range(0, row.max_audio) }),
    priceLabel,
  ].filter(Boolean).join(" · ");
}

export function studioInputIssue(kind: "image" | "video", images: number, limits?: CanvasVideoProfile | null, ratio?: string, seconds?: number) {
  const t = i18n.t.bind(i18n);
  if (kind === "image") return images <= MAX_IMAGE_REFERENCES ? undefined : t("drama.feedback.count");
  if (limits === undefined) return;
  if (!limits) return t("drama.feedback.unavailable");
  if (images < limits.min_images || images > limits.max_images) {
    const range = limits.min_images === limits.max_images ? String(limits.min_images) : `${limits.min_images}–${limits.max_images}`;
    return t("drama.feedback.imageLimit", { actual: images, range });
  }
  if (ratio && !limits.ratios.includes(ratio)) return `${t("drama.feedback.ratio")} ${limits.ratios.join(" / ")}`;
  if (seconds !== undefined && (!Number.isInteger(seconds) || seconds < limits.min_seconds || seconds > limits.max_seconds)) {
    return `${t("drama.feedback.duration")} ${videoSummary(limits)}`;
  }
}
