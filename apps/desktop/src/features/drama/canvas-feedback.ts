import { formatStarAiMediaPrice, type CanvasVideoProfile } from "@pi-desktop/shared";
import i18n from "i18next";
import type { Card } from "./canvas-graph";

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

/** Only map known error codes and validated capabilities. Never copy provider errors into the next turn. */
export function canvasReason(error: unknown, stage: "plan" | "quote" | "generation") {
  const problem = error as { code?: string; details?: { limits?: CanvasVideoProfile; providerStatus?: number; images?: number } } | undefined;
  const code = problem?.code;
  const limits = problem?.details?.limits;
  const status = problem?.details?.providerStatus;
  const generation = stage === "generation";
  const t = i18n.t.bind(i18n);
  if (status === 402 || code === "MEDIA_HTTP_402") return t("drama.feedback.quota");
  if (code === "PROVIDER_RATE_LIMITED" || code === "MEDIA_HTTP_429") return t("drama.feedback.rate");
  if (code === "STARAI_LOGIN_REQUIRED" || code === "MEDIA_AUTH_FAILED" || code === "PROVIDER_UNAUTHORIZED") return t("drama.feedback.login");
  if (code === "PERMISSION_DENIED") return t("drama.feedback.permission");
  if (code === "CANVAS_BUSY") return t("drama.feedback.busy");
  if (code === "MODEL_NOT_CONFIGURED" || code === "CANVAS_VIDEO_UNAVAILABLE") return t("drama.feedback.unavailable");
  if (code === "CANVAS_TOOLS_UNSUPPORTED") return t("drama.feedback.tools");
  if (code === "CANVAS_QUOTE_EXPIRED") return t("drama.feedback.expired");
  if (code === "CANVAS_REFERENCE_UNAVAILABLE") return t("drama.problem.reference");
  if (code === "CANVAS_SOURCE_TYPE") return t("drama.feedback.source");
  if (code === "CANVAS_IMAGE_COUNT") return t("drama.feedback.count");
  if (code === "CANVAS_SELECTION_INCOMPLETE") return t("drama.feedback.selection");
  if (code === "CANVAS_PAIR_INCOMPLETE") return t("drama.feedback.pair");
  if (code === "VOICE_REFERENCE") return t("drama.needVoice");
  if (code === "CANVAS_VIDEO_RATIO" || code === "CANVAS_VIDEO_DURATION" || code === "CANVAS_VIDEO_IMAGE_COUNT" || code === "CANVAS_VIDEO_MEDIA_COUNT") {
    if (code === "CANVAS_VIDEO_IMAGE_COUNT" && limits && Number.isInteger(problem?.details?.images)) {
      const range = limits.min_images === limits.max_images ? String(limits.min_images) : `${limits.min_images}–${limits.max_images}`;
      return t("drama.feedback.imageLimit", { actual: problem?.details?.images, range });
    }
    const reason = code === "CANVAS_VIDEO_RATIO" ? t("drama.feedback.ratio") : code === "CANVAS_VIDEO_DURATION" ? t("drama.feedback.duration")
      : code === "CANVAS_VIDEO_IMAGE_COUNT" ? t("drama.problem.imageCount") : t("drama.feedback.media");
    return limits ? `${reason} ${code === "CANVAS_VIDEO_RATIO" ? limits.ratios.join(" / ") : videoSummary(limits)}` : reason;
  }
  if (code === "CANVAS_TRUNCATED") return t("drama.feedback.limit");
  if (code === "CANVAS_INVALID_PLAN" || code === "CANVAS_ID_CONFLICT") return t("drama.invalidPlan");
  if (code === "CANVAS_CAPACITY" || code === "CONTEXT_TOO_LARGE" || (stage === "plan" && code === "INVALID_ARGUMENT")) return t("drama.feedback.size");
  if (code === "INVALID_ARGUMENT" || code === "MEDIA_INPUT_INVALID" || code === "IMAGE_INPUT_INVALID" || code === "IMAGE_INPUT_TOO_LARGE") return t("drama.feedback.invalid");
  if (code === "MEDIA_GENERATION_FAILED" || code === "AUDIO_FAILED") return t("drama.feedback.failed");
  if (code === "TIMEOUT" || code === "MEDIA_TIMEOUT") return [t("drama.feedback.timeout"), generation && t("drama.feedback.check")].filter(Boolean).join(" ");
  if (generation) return t("drama.feedback.check");
  if (code === "NETWORK_ERROR" || code === "STREAM_FAILED" || code === "TURN_ABORTED") return t("drama.feedback.network");
  if (code === "PROVIDER_ERROR") return t("drama.feedback.provider");
  return t(stage === "quote" ? "drama.problem.quote" : "drama.agentError");
}

export function canvasOutcome(jobs: Card[], edits: number, repaired: boolean) {
  const readyJobs = jobs.filter(card => card.status === "ready");
  const done = readyJobs.length;
  const pricedJobs = readyJobs.filter((card): card is Card & { cost: number } => typeof card.cost === "number" && Number.isFinite(card.cost));
  const totalCost = pricedJobs.reduce((sum, card) => sum + card.cost, 0);
  const formattedCost = pricedJobs.length > 0 ? formatStarAiMediaPrice(totalCost) : undefined;
  const counts = [
    repaired && (i18n.t("drama.feedback.fixed") || "Fixed"),
    edits && (i18n.t("drama.applied", { n: edits }) || `Applied ${edits} edits`),
    jobs.length && (i18n.t("drama.rendered", { done, total: jobs.length }) || `Generated ${done} of ${jobs.length}`),
    formattedCost && (i18n.t("drama.spentAmount", { cost: formattedCost }) || formattedCost),
  ].filter(Boolean).join(" · ");
  const failures = jobs.filter(card => card.problem).map(card => {
    const reason = card.reason ?? (i18n.t(card.status === "skipped" ? "drama.status.canceled" : "drama.problem.reference") || card.problem);
    return `${card.title} · ${card.job?.model}: ${reason}`;
  });
  return [counts, ...failures].join("\n");
}
