import { randomUUID } from "node:crypto";
import { constants, copyFile, realpath } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import {
  canvasFileKind, canvasImageDirectory, canvasVideoModels, STUDIO_VOICE_MODELS,
  type CanvasMediaRequest, type CanvasQuote, type CanvasRender,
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

async function terms(account: StarAiAccount, login: Login, request: CanvasMediaRequest): Promise<Terms> {
  login.check();
  const { model, kind, prompt, reference, seconds, ratio, instrumental } = request;
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 8000 || !model || typeof model !== "string") throw invalid();
  const ref = canvasFileKind(reference);
  if (reference !== undefined && !ref) throw invalid();
  if (kind === "video") {
    const profile = account.videoModels()?.find(item => item.model === model);
    if (!profile || !canvasVideoModels([model]).length || !ratio || !profile.ratios.includes(ratio)
      || (reference && ref !== "image") || instrumental !== undefined) throw invalid();
    const duration = seconds ?? profile.default_seconds;
    const resolution = profile.resolutions[0];
    const count = reference ? 1 : 0;
    if (!Number.isInteger(duration) || duration < profile.min_seconds || duration > profile.max_seconds || !resolution
      || count < profile.min_images || count > profile.max_images) throw invalid();
    const price = profile.prices[resolution];
    if (price === undefined || !Number.isFinite(price) || price < 0) throw invalid();
    return { seconds: duration, resolution, price, unit: profile.billing_mode === "per-second" ? "second" : "request" };
  }
  if (seconds !== undefined || ratio !== undefined) throw invalid();
  if (kind === "voice") {
    if (!STUDIO_VOICE_MODELS.some(id => id === model) || instrumental !== undefined) throw invalid();
    if (model === STUDIO_VOICE_MODELS[0] ? ref !== "image" && ref !== "voice" : !!reference) throw invalid();
  } else if (kind !== "music" || model !== "starai-music" || reference || (instrumental !== undefined && typeof instrumental !== "boolean")) throw invalid();
  const response = await login.models(AbortSignal.timeout(20000));
  if (!response.ok) throw invalid();
  const catalog = await response.json() as { success?: boolean; data?: { models?: { model: string; price: number; unit: string }[] } };
  login.check();
  const row = catalog.success === true && Array.isArray(catalog.data?.models) && catalog.data.models.find(item => item?.model === model);
  if (!row || !Number.isFinite(row.price) || row.price < 0 || (row.unit !== "request" && row.unit !== "second")) throw invalid();
  return { price: row.price, unit: row.unit };
}

function toolArgs(request: CanvasMediaRequest, quote: Terms) {
  const { kind, model, prompt, reference } = request;
  if (kind === "video") return { model, prompt, resolution: quote.resolution, seconds: quote.seconds, aspectRatio: request.ratio,
    ...(reference ? { images: [reference] } : {}) };
  if (kind === "music") return { model, prompt, confirm: true, instrumental: request.instrumental ?? true };
  return { model, prompt, confirm: true, ...(reference ? canvasFileKind(reference) === "image" ? { image: reference } : { audio: [reference] } : {}) };
}

/** An approval can only consume the exact quoted input once. No model-supplied consent. */
export function canvasMediaHandlers(getHost: CanvasHost, account: StarAiAccount, dataDir: string, busy: Set<string>) {
  const pending = new Map<string, { request: CanvasMediaRequest; terms: Terms; expires: number; login: Login }>();
  return {
    async quote(input: unknown): Promise<CanvasQuote> {
      const request = input as CanvasMediaRequest;
      const project = await canvasProject(getHost, request);
      // The account's scoped studio facade invalidates its check on sign-out or account changes.
      const login = await account.studioAudio();
      const price = await terms(account, login, request);
      if (request.reference) await canvasReference(project.root, request.reference);
      await project.check();
      login.check();
      for (const [id, row] of pending) if (row.expires <= Date.now() || row.request.sessionId === request.sessionId) pending.delete(id);
      if (pending.size >= 32) throw expired();
      const token = randomUUID();
      pending.set(token, { request: { ...request }, terms: price, expires: Date.now() + 300000, login });
      return { token, ...price };
    },
    async render(input: unknown): Promise<string> {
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
        if (request.reference) await canvasReference(root, request.reference);
        login.check();
        if (Date.now() >= row.expires) throw expired();
        const options = { getHost, dataDir, studioRoot: () => root, getStarAi: () => account };
        const tool = video ? createVideoGenerationTool(options) : createAudioGenerationTool(options);
        const result = await tool({ sessionId, toolCallId: token, args, signal: AbortSignal.timeout(60 * 60 * 1000) });
        const content = result.content as { result?: { path?: string }; files?: { path?: string }[] };
        const source = video ? content?.result?.path : content?.files?.[0]?.path;
        if (!result.ok || !source) throw starAiError("CANVAS_OUTPUT_UNAVAILABLE", "Check generation history before retrying.");
        await check();
        login.check();
        const path = `${canvasImageDirectory}/${request.kind}-${Date.now()}-${randomUUID()}${extname(source)}`;
        if (canvasFileKind(path) !== request.kind || await realpath(source) !== source
          || dirname(source) !== join(await realpath(dataDir), "scratch", sessionId)) throw invalid();
        await checkCanvasDirectory(dir, true);
        await copyFile(source, join(root, path), constants.COPYFILE_EXCL);
        return path;
      } finally { busy.delete(sessionId); }
    },
  };
}
