import { randomBytes } from "node:crypto";
import {
  CANVAS_DEFAULT_MODELS, canvasVideoProfiles, formatStarAiMediaPrice, GENERATED_MEDIA_MAX_BYTES,
  MAX_IMAGE_REFERENCES, parseImageResolution, STARAI_DEFAULT_IMAGE_RESOLUTION, STARAI_STUDIO_ASPECT_RATIOS,
  STARAI_STUDIO_IMAGE_MODELS, STUDIO_VOICE_MODELS, VIDEO_GENERATION_TIMEOUT_MS,
} from "@pi-desktop/shared";
import { CANVAS_POLL_MS } from "../infinite-canvas-polling";
import type { StarAiAccount } from "../star-ai-account";
import { audioEnvelope, waitForAudio } from "./audio-generation-service";
import { detectAudioType } from "./studio-audio-files";
import { readBounded, runStarAiStudioGeneration, type StudioMediaFile } from "./star-ai-studio-media";

type Account = Pick<StarAiAccount, "studioAudio" | "studioMedia" | "videoModels" | "workbenchChat">;
export type WorkbenchApproval = {
  model: string; description: string; price?: string; unit?: "second" | "request";
};
type Approve = (request: WorkbenchApproval) => Promise<boolean>;
const MiB = 1024 * 1024;
const formats = new Map([
  ["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"],
  ["audio/mpeg", "mp3"], ["audio/mp3", "mp3"], ["audio/wav", "wav"], ["audio/x-wav", "wav"],
  ["audio/mp4", "m4a"], ["audio/ogg", "ogg"], ["audio/flac", "flac"], ["audio/aac", "aac"],
  ["video/mp4", "mp4"], ["video/quicktime", "mov"], ["video/webm", "webm"],
]);
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function check(valid: unknown, message = "Invalid StarAI workbench request."): asserts valid {
  if (!valid) throw new Error(message);
}
function mediaInputs(input: Record<string, unknown>) {
  let total = 0;
  function files(values: unknown, kind: string, max: number): StudioMediaFile[] {
    if (values === undefined) return [];
    check(Array.isArray(values) && values.length <= max);
    return values.map(file => {
      check(record(file) && typeof file.type === "string" && file.type.startsWith(`${kind}/`));
      const extension = formats.get(file.type);
      const bytes = file.bytes;
      check(extension && bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= (kind === "video" ? 100 : 25) * MiB);
      total += bytes.length;
      check(total <= 128 * MiB);
      return { bytes, mimeType: file.type, extension };
    });
  }
  return { images: files(input.images, "image", 50), audio: files(input.audio, "audio", 10), videos: files(input.videos, "video", 10) };
}

function chatBody(value: unknown) {
  check(record(value) && Array.isArray(value.messages) && value.messages.length > 0 && value.messages.length <= 2048);
  const body: Record<string, unknown> = { messages: value.messages, stream: value.stream === true };
  for (const key of ["reasoning_effort", "tools", "tool_choice", "parallel_tool_calls", "stream_options", "temperature", "max_tokens", "max_completion_tokens", "response_format"]) {
    if (value[key] !== undefined) body[key] = value[key];
  }
  check(Buffer.byteLength(JSON.stringify(body)) <= 31 * MiB);
  for (const message of value.messages) {
    check(record(message) && ["user", "assistant", "system", "developer", "tool"].includes(String(message.role)));
    if (Array.isArray(message.content)) for (const part of message.content) {
      check(record(part) && (part.type === "text" && typeof part.text === "string" || part.type === "image_url" &&
        record(part.image_url) && typeof part.image_url.url === "string" && /^data:image\/(?:png|jpeg|webp);base64,/.test(part.image_url.url)));
    } else check(typeof message.content === "string" || (message.role === "assistant" && Array.isArray(message.tool_calls)));
  }
  return body;
}

/** The guest supplies content, never paths, credentials, provider endpoints, prices or consent. */
export async function generateWorkbench(account: Account, input: unknown, approve: Approve, parent: AbortSignal,
  onMediaSubmit?: () => void) {
  check(record(input) && typeof input.model === "string");
  const { kind, model, body, prompt } = input;
  const signal = AbortSignal.any([parent, AbortSignal.timeout(kind === "text" ? 180_000 : VIDEO_GENERATION_TIMEOUT_MS)]);
  signal.throwIfAborted();
  const login = await account.studioAudio(); // Capture the account before awaiting authorization.
  const verify = () => { signal.throwIfAborted(); login.check(); };
  async function confirm(details: Omit<WorkbenchApproval, "model">) {
    verify();
    if (!await approve({ model, ...details })) throw new DOMException("Generation cancelled.", "AbortError");
    verify();
  }
  if (kind === "text") {
    check(model === CANVAS_DEFAULT_MODELS.modelId);
    const request = chatBody(body);
    await confirm({ description: "" });
    const response = await account.workbenchChat(model, request, signal);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`StarAI chat failed (HTTP ${response.status}).`);
    }
    const content = await readBounded(response, 16 * MiB);
    verify();
    return { body: new TextDecoder().decode(content), contentType: request.stream ? "text/event-stream" : "application/json" };
  }
  check(typeof prompt === "string" && prompt.trim() && prompt.length <= 20_000);
  const refs = mediaInputs(input);
  const { images, audio, videos } = refs;
  if (kind === "audio") {
    check(STUDIO_VOICE_MODELS.some(id => id === model) && !videos.length);
    check(model === CANVAS_DEFAULT_MODELS.voice ? (images.length === 1 && !audio.length || !images.length && audio.length >= 1 && audio.length <= 6)
      : !images.length && !audio.length, "Reference voice requires one photo or 1–6 recordings; plain speech accepts none.");
    const catalog = await audioEnvelope(await login.models(signal));
    const row = Array.isArray(catalog.models) && catalog.models.find(item => item?.model === model);
    check(row && Number.isFinite(row.price) && row.price >= 0 && ["second", "request"].includes(row.unit), "Audio price unavailable.");
    await confirm({ description: prompt, price: formatStarAiMediaPrice(row.price), unit: row.unit });
    const form = new FormData();
    const clientId = `audio_${randomBytes(24).toString("hex")}`;
    for (const [key, value] of Object.entries({ kind, model, prompt, params: "{}", confirm: "true", client_request_id: clientId })) form.set(key, value);
    for (const [key, files] of [["image", images], ["audio", audio]] as const) {
      files.forEach((file, i) => form.append(`${key}[]`, new Blob([new Uint8Array(file.bytes)], { type: file.mimeType }), `${key}-${i}.${file.extension}`));
    }
    const task = await waitForAudio(login, clientId, await audioEnvelope(await login.submit(form, signal)), signal);
    check(task.model === model && task.count === 1);
    const response = await login.download(task.id, 0, signal);
    check(response.ok);
    const bytes = await readBounded(response, GENERATED_MEDIA_MAX_BYTES);
    const mimeType = detectAudioType(Buffer.from(bytes), response.headers.get("content-type") ?? "");
    check(mimeType.startsWith("audio/"));
    verify();
    return { files: [{ bytes, mimeType }] };
  }
  const aspectRatio = input.ratio || "16:9";
  check(typeof aspectRatio === "string" && STARAI_STUDIO_ASPECT_RATIOS.some(value => value === aspectRatio));
  if (kind === "image") {
    const count = input.count ?? 1;
    check(STARAI_STUDIO_IMAGE_MODELS.some(id => id === model) && !audio.length && !videos.length && images.length <= MAX_IMAGE_REFERENCES);
    check(typeof count === "number" && Number.isInteger(count) && count >= 1 && count <= 10);
    const resolution = parseImageResolution(input.resolution) ?? STARAI_DEFAULT_IMAGE_RESOLUTION;
    await confirm({ description: `${aspectRatio} · ${resolution} × ${count}\n${prompt}` });
    const files: StudioMediaFile[] = [];
    for (let i = 0; i < count; i++) {
      verify();
      if (i === 0) onMediaSubmit?.();
      const result = await runStarAiStudioGeneration(account.studioMedia, { kind, model, prompt, aspectRatio, resolution, images }, signal, { pollIntervalMs: CANVAS_POLL_MS.image });
      files.push(...result.files);
    }
    verify();
    return { files };
  }
  check(kind === "video" && model === CANVAS_DEFAULT_MODELS.video);
  const profile = () => canvasVideoProfiles(account.videoModels()).find(row => row.model === model);
  const limits = profile();
  check(limits && limits.ratios.includes(aspectRatio), "Video model or ratio unavailable.");
  check(images.length >= limits.min_images && images.length <= limits.max_images && audio.length <= limits.max_audio && videos.length <= limits.max_videos);
  const seconds = input.seconds ?? limits.default_seconds;
  check(typeof seconds === "number" && Number.isInteger(seconds) && seconds >= limits.min_seconds && seconds <= limits.max_seconds);
  const resolution = input.resolution && input.resolution !== "720p" ? input.resolution : limits.resolutions[0];
  check(typeof resolution === "string" && limits.resolutions.includes(resolution));
  const price = limits.prices?.[resolution];
  check(price !== undefined && Number.isFinite(price) && price >= 0);
  const terms = JSON.stringify(limits);
  await confirm({ description: `${aspectRatio} · ${resolution} · ${seconds}s\n${prompt}`,
    price: formatStarAiMediaPrice(price * (limits.billing_mode === "per-second" ? seconds : 1)), unit: "request" });
  check(JSON.stringify(profile()) === terms, "Video terms changed; review the new price.");
  verify();
  onMediaSubmit?.();
  const result = await runStarAiStudioGeneration(account.studioMedia, { kind, model, prompt, seconds, resolution, aspectRatio, ...refs }, signal, { pollIntervalMs: CANVAS_POLL_MS.video });
  verify();
  return { files: result.files };
}
