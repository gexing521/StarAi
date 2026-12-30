import { randomUUID } from "node:crypto";
import { constants, copyFile, realpath } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import {
  CANVAS_VIDEO_IMAGE_LIMIT, canvasFileKind, canvasImageDirectory, canvasInputIssue, canvasVideoProfiles,
  STUDIO_VOICE_MODELS, VIDEO_GENERATION_TIMEOUT_MS,
  type CanvasMediaOutput, type CanvasMediaRequest, type CanvasQuote, type CanvasRender,
} from "@pi-desktop/shared";
import type { StarAiAccount } from "../star-ai-account";
import { starAiError } from "../star-ai-session";
import { createAudioGenerationTool } from "./audio-generation-service";
import { createVideoGenerationTool } from "./video-generation-service";
import { canvasProject, canvasReference, checkCanvasDirectory, type CanvasHost } from "./canvas-project";

const invalid = () => starAiError("CANVAS_MEDIA_INVALID", "Check model, duration and references.");
const expired = () => starAiError("CANVAS_QUOTE_EXPIRED", "Refresh the price before submitting.");

type Terms = Omit<CanvasQuote, "token">;
type Login = Awaited<ReturnType<StarAiAccount["studioAudio"]>>;

/** Copy ordered inputs before the first await. Resolve types from project filenames, not caller labels. */
function mediaRequest(input: unknown) {
  const request = (input ?? {}) as CanvasMediaRequest;
  const { reference, references, kind } = request;
  if (references !== undefined && ((kind !== "video" && kind !== "voice") || reference !== undefined || !Array.isArray(references)
    || !references.length || references.length > CANVAS_VIDEO_IMAGE_LIMIT + 20)) throw invalid();
  const paths = references ? [...references] : reference !== undefined ? [reference] : [];
  if (new Set(paths).size !== paths.length) throw invalid();
  const kinds = paths.map(path => {
    const type = canvasFileKind(path);
    if (!type || (type === "video" && !/\.(mp4|mov)$/.test(path))) throw invalid();
    return type;
  });
  return { ...request, paths, kinds };
}
type MediaRequest = ReturnType<typeof mediaRequest>;

async function checkReferences(root: string, paths: string[]) {
  try {
    for (const path of paths) await canvasReference(root, path);
  } catch {
    throw starAiError("CANVAS_REFERENCE_UNAVAILABLE", "Check the linked canvas files.");
  }
}

async function terms(account: StarAiAccount, login: Login, request: MediaRequest): Promise<Terms> {
  login.check();
  const { model, kind, prompt, paths, kinds, seconds, ratio, instrumental } = request;
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 8000 || !model || typeof model !== "string") throw invalid();
  const profile = kind === "video" ? account.videoModels()?.find(item => item.model === model) : undefined;
  const limits = profile && canvasVideoProfiles([profile])[0];
  const issue = canvasInputIssue(kind, model, kinds, limits ?? null, ratio, seconds);
  if (issue) throw Object.assign(starAiError(issue, "Incompatible canvas inputs."), {
    data: { limits, images: kinds.filter(k => k === "image").length, seconds, ratio },
  });
  if (kind === "video") {
    if (!profile || !limits || !ratio || instrumental !== undefined) throw invalid();
    const duration = seconds ?? limits.default_seconds;
    const resolution = limits.resolutions[0];
    if (!Number.isInteger(duration) || duration < profile.min_seconds || duration > profile.max_seconds || !resolution) throw invalid();
    const price = profile.prices[resolution];
    if (price === undefined || !Number.isFinite(price) || price < 0) throw invalid();
    return { seconds: duration, resolution, price, unit: profile.billing_mode === "per-second" ? "second" : "request" };
  }
  if (seconds !== undefined || ratio !== undefined) throw invalid();
  if (kind === "voice") {
    if (!STUDIO_VOICE_MODELS.some(id => id === model) || instrumental !== undefined) throw invalid();
  } else if (kind !== "music" || model !== "starai-music" || paths.length || (instrumental !== undefined && typeof instrumental !== "boolean")) throw invalid();
  const response = await login.models(AbortSignal.timeout(20000));
  if (!response.ok) throw invalid();
  const catalog = await response.json() as { success?: boolean; data?: { models?: { model: string; price: number; unit: string }[] } };
  login.check();
  const row = catalog.success === true && Array.isArray(catalog.data?.models) && catalog.data.models.find(item => item?.model === model);
  if (!row || !Number.isFinite(row.price) || row.price < 0 || (row.unit !== "request" && row.unit !== "second")) throw invalid();
  return { price: row.price, unit: row.unit };
}

function toolArgs(request: MediaRequest, quote: Terms) {
  const { kind, model, prompt, paths, kinds } = request;
  const images = paths.filter((_, i) => kinds[i] === "image");
  const videos = paths.filter((_, i) => kinds[i] === "video");
  const audio = paths.filter((_, i) => kinds[i] === "voice" || kinds[i] === "music");
  if (kind === "video") return { model, prompt, resolution: quote.resolution, seconds: quote.seconds, aspectRatio: request.ratio,
    ...(images.length ? { images } : {}), ...(videos.length ? { videos } : {}), ...(audio.length ? { audio } : {}) };
  if (kind === "music") return { model, prompt, confirm: true, instrumental: request.instrumental ?? true };
  return { model, prompt, confirm: true, ...(images.length ? { image: images[0] } : audio.length ? { audio } : {}) };
}

/** An approval can only consume the exact quoted input once. No model-supplied consent. */
export function canvasMediaHandlers(getHost: CanvasHost, account: StarAiAccount, dataDir: string, busy: Set<string>) {
  const pending = new Map<string, { request: MediaRequest; terms: Terms; expires: number; login: Login }>();
  return {
    async quote(input: unknown): Promise<CanvasQuote> {
      const request = mediaRequest(input);
      const project = await canvasProject(getHost, request);
      // The account's scoped studio facade invalidates its check on sign-out or account changes.
      const login = await account.studioAudio();
      const price = await terms(account, login, request);
      await checkReferences(project.root, request.paths);
      await project.check();
      login.check();
      for (const [id, row] of pending) if (row.expires <= Date.now() || row.request.sessionId === request.sessionId) pending.delete(id);
      if (pending.size >= 32) throw expired();
      const token = randomUUID();
      pending.set(token, { request, terms: price, expires: Date.now() + VIDEO_GENERATION_TIMEOUT_MS, login });
      return { token, ...price };
    },
    async render(input: unknown): Promise<CanvasMediaOutput> {
      const { sessionId, projectPath, token } = (input ?? {}) as CanvasRender;
      const row = pending.get(token);
      if (!row || row.request.sessionId !== sessionId || row.request.projectPath !== projectPath || busy.has(sessionId)) throw expired();
      pending.delete(token);
      busy.add(sessionId);
      try {
        const { request, login } = row;
        const { host, root, dir, check } = await canvasProject(getHost, request);
        if (Date.now() >= row.expires || JSON.stringify(await terms(account, login, request)) !== JSON.stringify(row.terms)) throw expired();
        const video = request.kind === "video";
        const toolName = video ? "GenerateVideo" : "GenerateAudio";
        const args = toolArgs(request, row.terms);
        const gate = await host.call<{ ok: boolean }>("tools.execute", { sessionId, mode: "agent", toolName, toolCallId: token, args });
        if (!gate.ok) throw starAiError("PERMISSION_DENIED", "Canvas request denied.");
        await check();
        await checkCanvasDirectory(dir, true);
        await checkReferences(root, request.paths);
        login.check();
        if (Date.now() >= row.expires) throw expired();
        const options = { getHost, dataDir, studioRoot: () => root, getStarAi: () => account };
        const tool = video ? createVideoGenerationTool(options) : createAudioGenerationTool(options);
        const result = await tool({ sessionId, toolCallId: token, args, signal: AbortSignal.timeout(VIDEO_GENERATION_TIMEOUT_MS) });
        const content = result.content as {
          billedAmount?: number;
          result?: { path?: string; billedAmount?: number };
          files?: { path?: string }[];
        };
        const source = video ? content?.result?.path : content?.files?.[0]?.path;
        if (!result.ok || !source) {
          const code = result.errorCode && /^(?:MEDIA_[A-Z0-9_]+|STARAI_LOGIN_REQUIRED|AUDIO_FAILED|PERMISSION_DENIED|INVALID_ARGUMENT)$/.test(result.errorCode)
            ? result.errorCode : "CANVAS_OUTPUT_UNAVAILABLE";
          throw starAiError(code, "Check generation history before retrying.");
        }
        await check();
        login.check();
        const path = `${canvasImageDirectory}/${request.kind}-${Date.now()}-${randomUUID()}${extname(source)}`;
        if (canvasFileKind(path) !== request.kind || await realpath(source) !== source
          || dirname(source) !== join(await realpath(dataDir), "scratch", sessionId)) throw invalid();
        await checkCanvasDirectory(dir, true);
        await copyFile(source, join(root, path), constants.COPYFILE_EXCL);
        const reportedCost = video ? content?.result?.billedAmount : content?.billedAmount;
        const fallbackCost = row.terms.unit === "request"
          ? row.terms.price
          : row.terms.seconds
            ? Number((row.terms.price * row.terms.seconds).toFixed(6))
            : undefined;
        const cost = typeof reportedCost === "number" && Number.isFinite(reportedCost) && reportedCost >= 0
          ? reportedCost
          : fallbackCost;
        return { path, ...(cost !== undefined ? { cost } : {}) };
      } finally { busy.delete(sessionId); }
    },
  };
}
