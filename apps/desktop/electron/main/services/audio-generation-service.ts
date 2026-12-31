import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { VIDEO_GENERATION_TIMEOUT_MS } from "@pi-desktop/shared";
import type { LocalToolHandler } from "../agent-sidecar";
import type { HostProcess } from "../host-process";
import type { StarAiAccount } from "../star-ai-account";
import { imageInputLoader } from "./image-inputs";
import { mediaInputLoader } from "./video-generation-service";
import { audioDirectory, saveAudioFiles } from "./studio-audio-files";

const text = "starai-doubao-seed-audio-1-5";
const reference = `${text}-reference`;
const sync = `${text}-sync`;
const music = "starai-music";
const models = [text, reference, sync, music];
const voicePattern = /^[a-zA-Z0-9_-]{1,200}$/;
const generationPattern = /^[a-f0-9]{40}$/;
const requestPattern = /^audio_[a-f0-9]{48}$/;
type Args = Record<string, unknown>;

class AudioError extends Error {
  readonly errorCode: string;
  constructor(errorCode: string, message: string) {
    super(message);
    this.errorCode = errorCode;
  }
}
function validate(condition: unknown, message = "Invalid audio parameters. Check listModels."): asserts condition {
  if (!condition) throw new AudioError("INVALID_ARGUMENT", message);
}
function record(value: unknown): value is Args {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function localPath(path: unknown): path is string {
  return typeof path === "string" && !!path.trim() && path.length <= 4096 && !path.includes("\0") && !/^\w+:\/\//.test(path);
}
function generationInput(args: Args) {
  validate(args.confirm === true, "Get explicit approval of the price before setting confirm:true.");
  const { prompt, image, video, voiceIds = [], audio = [], returnVideo, outputFormat, lyrics, instrumental, vocalGender, version } = args;
  validate(typeof prompt === "string" && prompt.trim() && Array.from(prompt).length <= 20000);
  validate(Array.isArray(voiceIds) && voiceIds.every(id => typeof id === "string" && voicePattern.test(id)));
  validate(Array.isArray(audio) && audio.every(localPath) && audio.length + voiceIds.length <= 6);
  validate((image === undefined || localPath(image)) && (video === undefined || localPath(video)));
  const refs = audio.length + voiceIds.length;
  const song = [lyrics, instrumental, vocalGender, version].some(value => value !== undefined);
  const model = args.model === undefined ? (video ? sync : image || refs ? reference : song ? music : text) : args.model;
  validate(typeof model === "string" && models.includes(model));
  validate(!song || model === music);
  validate(!refs || model === reference || model === sync);
  validate(!image || (model === reference && !refs));
  validate(model !== reference || image || refs, "Reference generation requires one image or 1–6 voices/recordings.");
  validate((model === sync) === !!video && (!video || !prompt.includes("@视频")), "Sync requires a local video and no @视频 tags.");
  validate(returnVideo === undefined || (model === sync && typeof returnVideo === "boolean"));
  validate(outputFormat === undefined || (model !== music && typeof outputFormat === "string" && ["mp3", "wav", "ogg_opus"].includes(outputFormat)));
  validate(instrumental === undefined || typeof instrumental === "boolean");
  validate(lyrics === undefined || (typeof lyrics === "string" && lyrics.length <= 20000 && !instrumental));
  validate(version === undefined || (typeof version === "string" && ["standard", "creative", "fast"].includes(version)));
  validate(vocalGender === undefined || (typeof vocalGender === "string" && ["auto", "m", "f"].includes(vocalGender)));
  const params = {
    voice_id: voiceIds.length ? voiceIds : undefined, output_format: outputFormat, return_video: returnVideo,
    lyrics, make_instrumental: instrumental === undefined ? undefined : instrumental ? "instrumental" : "song",
    vocal_gender: vocalGender, version,
  };
  return { model, prompt: prompt.trim(), params, image, video, audio };
}

function placeholder(value: unknown): boolean {
  return typeof value === "string" && /^[\s\u200b]*$/u.test(value);
}

// An empty search is a legitimate free operation. Only disambiguate it for
// explicit, approved generation with the provider's filled selector fields.
function normalizeArgs(args: Args): Args {
  const filledSelectors = args.listModels === false && args.searchVoices === "" &&
    placeholder(args.previewVoice) && placeholder(args.taskId) && args.offset === 0 &&
    (args.limit === 1 || args.limit === 10);
  if (filledSelectors && args.confirm === true && typeof args.prompt === "string" && !placeholder(args.prompt) &&
      typeof args.model === "string" && models.includes(args.model)) {
    const clean = { ...args };
    for (const key of ["searchVoices", "previewVoice", "taskId", "offset", "limit"]) delete clean[key];
    for (const key of ["image", "video", "lyrics"]) if (placeholder(clean[key])) delete clean[key];
    if (args.model !== sync && args.returnVideo === false) delete clean.returnVideo;
    if (args.model === music) {
      if (args.outputFormat === "mp3") delete clean.outputFormat;
    } else {
      if (args.version === "standard") delete clean.version;
      if (args.instrumental === false) delete clean.instrumental;
      if (args.vocalGender === "auto") delete clean.vocalGender;
    }
    return clean;
  }

  const listing = args.listModels === true;
  const lookup = (args.previewVoice !== undefined && !placeholder(args.previewVoice)) ||
    (args.taskId !== undefined && !placeholder(args.taskId));
  if (!listing && args.searchVoices === undefined) return args;
  return Object.fromEntries(Object.entries(args).filter(([key, value]) => {
    switch (key) {
      case "listModels": case "confirm": case "returnVideo": case "instrumental":
        return value !== false;
      case "searchVoices":
        return !(listing || lookup) || value !== "";
      case "offset": return listing ? !Number.isSafeInteger(value) : !lookup || value !== 0;
      case "limit": return listing ? !Number.isSafeInteger(value) : !lookup || (value !== 1 && value !== 10);
      // Schema-filling clients use nonempty sentinels for minLength fields.
      // Recognize them only for a catalog GET, never as IDs or file paths.
      case "prompt":
        return !placeholder(value) && !(listing && (value === "listModels" || value === "list"));
      case "image": case "video":
        return !placeholder(value) && !(listing && (value === "no" || value === "/dev/null"));
      case "previewVoice": case "taskId":
        return !placeholder(value) && !(listing && value === "none");
      case "lyrics": return !placeholder(value);
      case "voiceIds": case "audio":
        return !Array.isArray(value) || value.length !== 0;
      case "model": return typeof value !== "string" || !models.includes(value);
      case "outputFormat": return value !== "mp3";
      case "version": return value !== "standard";
      case "vocalGender": return value !== "auto";
      default: return true;
    }
  }));
}

function parse(raw: unknown) {
  validate(record(raw));
  const value = normalizeArgs(raw);
  const only = (...keys: string[]) => validate(Object.keys(value).every(key => keys.includes(key)),
    "Use one audio operation at a time. For model discovery send only {listModels:true}. Omit unrelated fields; do not repeat invalid calls.");
  if (value.listModels === true) {
    only("listModels");
    return { kind: "models" } as const;
  }
  if (value.searchVoices !== undefined) {
    only("searchVoices", "offset", "limit");
    const { searchVoices: query, offset = 0, limit = 10 } = value;
    validate(typeof query === "string" && query.length <= 200 && typeof offset === "number" && Number.isSafeInteger(offset) && offset >= 0);
    validate(typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= 30);
    return { kind: "voices", query, offset, limit } as const;
  }
  if (value.previewVoice !== undefined) {
    only("previewVoice");
    validate(typeof value.previewVoice === "string" && voicePattern.test(value.previewVoice));
    return { kind: "preview", voice: value.previewVoice } as const;
  }
  if (value.taskId !== undefined) {
    only("taskId");
    validate(typeof value.taskId === "string" && (generationPattern.test(value.taskId) || requestPattern.test(value.taskId)));
    return { kind: "resume", id: value.taskId } as const;
  }
  only("model", "prompt", "confirm", "audio", "video", "image", "voiceIds", "outputFormat", "returnVideo", "lyrics", "instrumental", "version", "vocalGender", "listModels");
  validate(value.listModels === undefined || value.listModels === false);
  return { kind: "generate", ...generationInput(value) } as const;
}

export async function audioEnvelope(response: Response): Promise<Args> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const message = response.status === 403 ? "Audio generation is unavailable for this account."
      : response.status === 400 ? "Check audio inputs, voice IDs and model limits."
      : `StarAI audio request failed (HTTP ${response.status}).`;
    throw new AudioError(`AUDIO_HTTP_${response.status}`, message);
  }
  const body: unknown = await response.json();
  if (!record(body) || body.success !== true || !record(body.data)) throw new AudioError("INVALID_RESPONSE", "Invalid StarAI audio response.");
  return body.data;
}

export function createAudioGenerationTool(options: {
  dataDir: string;
  getHost: () => Pick<HostProcess, "call"> | null;
  studioRoot?: (sessionId: string) => string | undefined;
  getStarAi: () => Pick<StarAiAccount, "studioAudio"> | undefined;
}): LocalToolHandler {
  return async ({ sessionId, toolCallId, args, signal: parent }) => {
    const studio = options.studioRoot?.(sessionId);
    let taskId: string | undefined;
    const signal = AbortSignal.any([parent, AbortSignal.timeout(VIDEO_GENERATION_TIMEOUT_MS)]);
    try {
      const input = parse(args);
      signal.throwIfAborted();
      const api = await options.getStarAi()?.studioAudio();
      if (!api) throw new AudioError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
      if (input.kind === "models" || input.kind === "voices") {
        const data = await audioEnvelope(await (input.kind === "models" ? api.models(signal) : api.voices(input.query, input.offset, input.limit, signal)));
        api.check();
        return { ok: true, content: input.kind === "models" ? { kind: "audio-models", models: data.models }
          : { kind: "audio-voices", voices: data.voices, total: data.total, offset: data.offset } };
      }
      const host = options.getHost();
      if (!host) throw new AudioError("HOST_UNAVAILABLE", "Host unavailable.");
      const { path } = await host.call<{ path: string }>("session.getScratchPath", { sessionId });
      const dir = await audioDirectory(options.dataDir, sessionId, path);
      if (input.kind === "preview") {
        const files = await saveAudioFiles(dir, 1, () => api.preview(input.voice, signal), api.check, signal, true);
        return { ok: true, content: { kind: "audio-preview", voiceId: input.voice, files } };
      }
      let dto: Args;
      if (input.kind === "generate") {
        const { session } = await host.call<{ session?: { projectPath?: string } }>("session.get", { id: sessionId, messageLimit: 1 });
        if (!session) throw new AudioError("SESSION_NOT_FOUND", "Session unavailable.");
        const roots = { dataDir: options.dataDir, scratchPath: dir.path, projectPath: studio ?? session.projectPath };
        const form = new FormData();
        const images = input.image ? await imageInputLoader(roots)([input.image]) : [];
        const load = mediaInputLoader({ ...roots, imageBytes: images[0]?.bytes.length ?? 0, signal });
        const groups = { image: images, audio: await load(input.audio, false), video: input.video ? await load([input.video], true) : [] };
        for (const [kind, files] of Object.entries(groups)) {
          files.forEach((file, i) => form.append(`${kind}[]`, new Blob([new Uint8Array(file.bytes)], { type: file.mimeType }), `${kind}-${i}.${file.extension}`));
        }
        form.set("model", input.model);
        form.set("prompt", input.prompt);
        form.set("params", JSON.stringify(input.params));
        form.set("kind", "audio");
        form.set("confirm", "true");
        signal.throwIfAborted();
        api.check();
        // Stable across duplicate delivery, even when the submission response is lost.
        taskId = `audio_${createHash("sha256").update(JSON.stringify([sessionId, toolCallId])).digest("hex").slice(0, 48)}`;
        form.set("client_request_id", taskId);
        dto = await audioEnvelope(await api.submit(form, signal));
      } else {
        taskId = input.id;
        dto = await audioEnvelope(await api.get(taskId, signal));
      }
      const result = await waitForAudio(api, taskId, dto, signal, id => { taskId = id; });
      const files = await saveAudioFiles(dir, result.count, index => api.download(result.id, index, signal), api.check, signal);
      return { ok: true, content: { kind: "generated-audio", model: result.model, taskId, files,
        ...(typeof result.billedAmount === "number" ? { billedAmount: result.billedAmount } : {}) } };
    } catch (error) {
      const login = record(error) && error.errorCode === "STARAI_LOGIN_REQUIRED";
      const errorCode = login ? "STARAI_LOGIN_REQUIRED" : parent.aborted ? "MEDIA_CANCELLED" : signal.aborted ? "MEDIA_TIMEOUT"
        : error instanceof AudioError ? error.errorCode : "AUDIO_UNAVAILABLE";
      let message = login ? "Sign in to StarAI." : signal.aborted ? "Stopped waiting for audio." : error instanceof AudioError ? error.message : "Unable to process StarAI audio.";
      if (taskId && errorCode !== "AUDIO_FAILED") message += ` Check only with taskId=${taskId}; do not resubmit.`;
      return { ok: false, isError: true, errorCode, content: { kind: "audio-generation-error", message, errorCode, ...(taskId ? { taskId } : {}) } };
    }
  };
}

export async function waitForAudio(api: Awaited<ReturnType<StarAiAccount["studioAudio"]>>, taskId: string,
  dto: Args, signal: AbortSignal, onId?: (id: string) => void) {
  for (;;) {
    signal.throwIfAborted();
    api.check();
    if (dto.kind !== "audio" || typeof dto.id !== "string" || !generationPattern.test(dto.id) ||
        typeof dto.model !== "string" || !models.includes(dto.model) ||
        (generationPattern.test(taskId) ? taskId !== dto.id : dto.client_request_id !== taskId)) {
      throw new AudioError("INVALID_RESPONSE", "Unexpected audio task.");
    }
    taskId = dto.id;
    onId?.(taskId);
    if (dto.status === "completed" || dto.status === "succeeded") {
      const count = Array.isArray(dto.result_urls) ? dto.result_urls.length : 0;
      return { id: taskId, count, model: dto.model, billedAmount: dto.billed_amount };
    }
    if (["failed", "cancelled", "canceled"].includes(String(dto.status))) throw new AudioError("AUDIO_FAILED", "Audio generation failed or was cancelled.");
    await delay(5000, undefined, { signal });
    dto = await audioEnvelope(await api.get(taskId, signal));
  }
}
