import type { CanvasAction, CanvasGenerate, CanvasNode, CanvasTurn } from "./canvas.js";
import { MAX_IMAGE_REFERENCES } from "./image-generation.js";
import { canvasVideoModels, STARAI_STUDIO_ASPECT_RATIOS, STUDIO_VOICE_MODELS, type StudioVideoModel } from "./video-generation.js";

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

export function canvasSourceIds(job: CanvasGenerate) {
  return job.sources ?? (job.source ? [job.source] : []);
}

export function canvasInputIssue(kind: CanvasGenerate["kind"], model: string, kinds: CanvasNode["kind"][],
  video?: CanvasVideoProfile | null, ratio?: string, seconds?: number) {
  const images = kinds.filter(k => k === "image").length;
  const clips = kinds.filter(k => k === "video").length;
  const audio = kinds.filter(k => k === "voice" || k === "music").length;
  if (kind === "image") {
    if (clips || audio) return "CANVAS_SOURCE_TYPE";
    if (images > MAX_IMAGE_REFERENCES) return "CANVAS_IMAGE_COUNT";
  } else if (kind === "video") {
    if (video === null) return "CANVAS_VIDEO_UNAVAILABLE";
    if (!video) return;
    if (images < video.min_images || images > video.max_images) return "CANVAS_VIDEO_IMAGE_COUNT";
    if (audio > video.max_audio || clips > video.max_videos) return "CANVAS_VIDEO_MEDIA_COUNT";
    if (ratio && !video.ratios.includes(ratio)) return "CANVAS_VIDEO_RATIO";
    if (seconds !== undefined && (!Number.isInteger(seconds) || seconds < video.min_seconds || seconds > video.max_seconds)) return "CANVAS_VIDEO_DURATION";
  } else if (kind === "voice" && model === STUDIO_VOICE_MODELS[0]) {
    if (clips || kinds.includes("music") || (images ? images !== 1 || audio > 0 : !audio || audio > 6)) return "VOICE_REFERENCE";
  } else if (images || clips || audio) return "CANVAS_SOURCE_TYPE";
}

/** Preflight proposed IDs and media constraints without writing anything or reading files. */
export function canvasPlanIssue(turn: CanvasTurn, actions: CanvasAction[], profile?: CanvasVideoProfile | null) {
  const cards = new Map<string, Pick<CanvasNode, "kind"> & { status: string }>(turn.nodes.map(n => [n.id, n]));
  const used = new Set(cards.keys());
  const required = new Set<string>();
  const selected = turn.nodes.filter(n => turn.selection.includes(n.id) && n.kind === "image");
  const portraits = selected.length ? selected : turn.nodes.filter(n => n.kind === "image" && n.status === "ready");
  const pair = portraits.length === 2 && /(?:[他她它]们?俩|两人|这两[张个位]|二人|\bboth\b|\bthe two of them\b)/iu.test(turn.instruction);
  // A single composite of a multi-selection must account for every selected image. Never attach missing inputs by guesswork.
  const composite = selected.length > 1 && actions.filter(a => a.op === "generate" && (a.kind === "image" || a.kind === "video")).length === 1
    && /(?:所选|选中|合成|合并|全部|一起|同框|这几张|\b(?:all|selected|combine|merge|together)\b)/iu.test(turn.instruction);
  for (const action of actions) {
    if (action.op === "generate" || action.op === "create") {
      if (used.has(action.id)) return "CANVAS_ID_CONFLICT";
      if (action.op === "generate") {
        const ids = canvasSourceIds(action);
        const kinds: CanvasNode["kind"][] = [];
        for (const id of ids) {
          const source = cards.get(id);
          if (!source || source.status !== "ready") return "CANVAS_REFERENCE_UNAVAILABLE";
          if (action.sources && (source.kind === "text" || source.kind === "shot")) return "CANVAS_SOURCE_TYPE";
          kinds.push(source.kind);
          required.add(id);
        }
        if ((pair || composite) && (action.kind === "video" || action.kind === "image") && portraits.some(n => !ids.includes(n.id))) {
          return portraits.length === 2 ? "CANVAS_PAIR_INCOMPLETE" : "CANVAS_SELECTION_INCOMPLETE";
        }
        const model = action.kind === "music" ? "starai-music" : turn.models[action.kind];
        const issue = canvasInputIssue(action.kind, model, kinds, profile, action.ratio ?? turn.ratio, action.seconds);
        if (issue) return { code: issue, images: kinds.filter(kind => kind === "image").length };
      }
      used.add(action.id);
      cards.set(action.id, { kind: action.kind, status: "ready" });
      if (cards.size > 200) return "CANVAS_CAPACITY";
    } else {
      const ids = "ids" in action ? action.ids : "from" in action ? [action.from, action.to] : [action.id];
      if (ids.some(id => !cards.has(id))) return "CANVAS_REFERENCE_UNAVAILABLE";
      if (action.op === "remove") {
        if (ids.some(id => required.has(id))) return "CANVAS_REFERENCE_UNAVAILABLE";
        for (const id of ids) cards.delete(id);
      }
    }
  }
}
