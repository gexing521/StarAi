import { randomUUID } from "node:crypto";
import { mkdir, open, realpath, writeFile } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import {
  parseVideoGenerationInput,
  STARAI_DEFAULT_VIDEO_MODEL,
  STARAI_STUDIO_VIDEO_MODELS,
  STARAI_PROVIDER_ID,
} from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";
import type { LocalToolHandler } from "../agent-sidecar";
import type { StarAiAccount } from "../star-ai-account";
import { generatedMediaUrlFromScratchRoot } from "./star-ai-media-url";
import { imageInputLoader } from "./image-inputs";
import { runStarAiStudioGeneration, type StudioMediaFile } from "./star-ai-studio-media";

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const AUDIO_MIME: Record<string, { mimeType: string; extension: string }> = {
  ".mp3": { mimeType: "audio/mpeg", extension: "mp3" },
  ".wav": { mimeType: "audio/wav", extension: "wav" },
  ".m4a": { mimeType: "audio/mp4", extension: "m4a" },
  ".aac": { mimeType: "audio/aac", extension: "aac" },
  ".ogg": { mimeType: "audio/ogg", extension: "ogg" },
  ".flac": { mimeType: "audio/flac", extension: "flac" },
};

function failure(errorCode: string, message: string) {
  return {
    ok: false,
    isError: true,
    errorCode,
    content: { kind: "video-generation-error", errorCode, message },
  };
}

export function mediaInputLoader(options: { projectPath?: string; scratchPath: string; dataDir: string; imageBytes: number; signal: AbortSignal }) {
  let remaining = 340 * 1024 * 1024 - options.imageBytes;
  return async (refs: string[], video: boolean): Promise<StudioMediaFile[]> => {
    const roots = await Promise.all(
      [options.projectPath, options.scratchPath, resolve(options.dataDir, "attachments")]
        .filter((root): root is string => !!root)
        .map((root) => realpath(root).catch(() => null)),
    );
    const results: StudioMediaFile[] = [];
    for (const ref of refs) {
      options.signal.throwIfAborted();
      const candidate = /^attachments[\\/][a-f0-9]{64}$/.test(ref)
        ? resolve(options.dataDir, ref)
        : isAbsolute(ref)
          ? ref
          : options.projectPath
            ? resolve(options.projectPath, ref)
            : resolve(options.scratchPath, ref);
      const path = await realpath(candidate);
      if (
        !roots.some((root) => {
          if (!root) return false;
          const rel = relative(root, path);
          return !!rel && !rel.startsWith("..") && !isAbsolute(rel);
        })
      ) {
        throw Object.assign(new Error("Media input is outside the session and project roots"), {
          errorCode: "MEDIA_INPUT_OUTSIDE_ROOT",
        });
      }
      const ext = extname(path).toLowerCase();
      const type = video ? { mimeType: "video/mp4", extension: ext === ".mov" ? "mov" : "mp4" }
        : AUDIO_MIME[ext] ?? { mimeType: "audio/mpeg", extension: "mp3" };
      const file = await open(path, "r");
      try {
        const stats = await file.stat();
        const limit = video ? 128 * 1024 * 1024 : MAX_AUDIO_BYTES;
        if (!stats.isFile() || stats.size <= 0 || stats.size > Math.min(limit, remaining)) {
          throw Object.assign(new Error("Invalid reference or upload too large (128 MiB/video, 25 MiB/audio, 340 MiB total)."), {
            errorCode: "MEDIA_INPUT_INVALID",
          });
        }
        remaining -= stats.size;
        const bytes = Buffer.alloc(stats.size);
        let offset = 0;
        while (offset < bytes.length) {
          const chunk = await file.read(bytes, offset, bytes.length - offset, null);
          if (!chunk.bytesRead) break;
          offset += chunk.bytesRead;
        }
        if (offset !== stats.size || (video && (bytes.length < 12 || bytes.toString("ascii", 4, 8) !== "ftyp"))) {
          throw Object.assign(new Error("Incomplete reference or invalid MP4/MOV video."), { errorCode: "MEDIA_INPUT_INVALID" });
        }
        results.push({ bytes, ...type });
      } finally {
        await file.close();
      }
    }
    return results;
  };
}

export function createVideoGenerationTool(options: {
  dataDir: string;
  getHost: () => Pick<HostProcess, "call"> | null;
  studioRoot?: (sessionId: string) => string | undefined;
  getStarAi: () => Pick<StarAiAccount, "isSignedIn" | "studioMedia"> & Partial<Pick<StarAiAccount, "studioDefaults" | "videoModels">> | undefined;
}): LocalToolHandler {
  return async ({ sessionId, args, signal }) => {
    const studio = options.studioRoot?.(sessionId);
    const request = args as { listModels?: unknown; model?: unknown } | null;
    const preflight = request?.listModels === true || request?.model == null ? options.getStarAi() : undefined;
    const catalog = preflight?.videoModels?.();
    const preferred = preflight?.studioDefaults?.()?.videoModel;
    const available = (model: string) => catalog === undefined
      ? STARAI_STUDIO_VIDEO_MODELS.some((id) => id === model)
      : catalog.some((entry) => entry.model === model);
    const defaultVideoModel = preferred && available(preferred) ? preferred
      : available(STARAI_DEFAULT_VIDEO_MODEL) ? STARAI_DEFAULT_VIDEO_MODEL : null;
    if (request?.listModels === true) {
      const starAi = preflight;
      if (!await starAi?.isSignedIn()) return failure("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
      return { ok: true, isError: false, content: { kind: "video-models", defaultModel: defaultVideoModel,
        models: catalog ?? STARAI_STUDIO_VIDEO_MODELS.map((model) => ({ model })), legacy: catalog === undefined } };
    }
    if (request?.model == null && !defaultVideoModel) {
      return failure("INVALID_ARGUMENT", "No available default video model. Check listModels and select a model.");
    }
    let input;
    try { input = parseVideoGenerationInput(args, defaultVideoModel ?? STARAI_DEFAULT_VIDEO_MODEL); }
    catch (error) { return failure("INVALID_ARGUMENT", error instanceof Error ? error.message : "Invalid video request."); }
    if (
      (input.model === "minimax_h3_768p" || input.model === "minimax_h3_480p") &&
      (!input.images || input.images.length === 0)
    ) {
      return failure(
        "INVALID_ARGUMENT",
        `${input.model} requires 1–9 reference images. Call GenerateImages first to create a keyframe image and pass its local path in \`images\`, or pass \`model: "grok-imagine-video-1.5（按次）"\` for text-only video generation.`,
      );
    }
    if (input.model === "gk-video-3.5-lk" && (!input.images || input.images.length !== 1)) {
      return failure(
        "INVALID_ARGUMENT",
        'gk-video-3.5-lk requires exactly 1 first-frame reference image in `images`.',
      );
    }
    if (input.model === "grok-imagine-video-1.5" || input.model === "grok-imagine-video-1.5（按次）") {
      if (input.resolution && input.resolution !== "720p") {
        return failure("INVALID_ARGUMENT", "Grok requires 720p resolution.");
      }
      if (input.aspectRatio && !["16:9", "9:16", "1:1"].includes(input.aspectRatio)) {
        return failure("INVALID_ARGUMENT", "Use 16:9, 9:16 or 1:1 for Grok aspectRatio.");
      }
      if ((input.images?.length ?? 0) > 7 || input.audio?.length || input.videos?.length) {
        return failure("INVALID_ARGUMENT", "Grok accepts up to 7 reference images and no audio.");
      }
      if (input.seconds !== undefined && (input.seconds < 4 || input.seconds > 15)) {
        return failure("INVALID_ARGUMENT", "Grok requires 4–15 seconds.");
      }
      input.model = "grok-imagine-video-1.5（按次）";
      input.resolution = "720p";
      input.aspectRatio ??= "16:9";
      input.seconds ??= 6;
    }
    const starAi = preflight ?? options.getStarAi();
    const models = starAi?.videoModels?.();
    const profile = models?.find((item) => item.model === input.model);
    if (profile) {
      input.seconds ??= profile.default_seconds;
      input.resolution ??= profile.resolutions[0];
      input.aspectRatio ??= profile.ratios[0];
      const count = input.images?.length ?? 0;
      if (count < profile.min_images) return failure("INVALID_ARGUMENT", `${input.model} requires ${profile.min_images} or more images.`);
      if (count > profile.max_images || (input.audio?.length ?? 0) > profile.max_audio || (input.videos?.length ?? 0) > profile.max_videos ||
          input.seconds < profile.min_seconds || input.seconds > profile.max_seconds || !input.resolution || !profile.resolutions.includes(input.resolution) ||
          !input.aspectRatio || !profile.ratios.includes(input.aspectRatio)) {
        return failure("INVALID_ARGUMENT", `Unsupported parameters for ${input.model}. Check listModels for current limits.`);
      }
    } else if (models || !STARAI_STUDIO_VIDEO_MODELS.some((model) => model === input.model)) {
      return failure("INVALID_ARGUMENT", "Video model unavailable. Refresh StarAI settings and check listModels.");
    } else if (input.videos?.length || (input.images?.length ?? 0) > 9 || (input.audio?.length ?? 0) > 3 || (input.seconds ?? 0) > 15) {
      return failure("INVALID_ARGUMENT", "Unsupported references or duration on a legacy relay.");
    }
    const host = options.getHost();
    if (!host) return failure("HOST_UNAVAILABLE", "Host unavailable.");
    if (!starAi || !(await starAi.isSignedIn())) {
      return failure(
        "STARAI_LOGIN_REQUIRED",
        "Sign in to your StarAI account in Settings > Models before generating videos.",
      );
    }

    const { path } = await host.call<{ path: string }>("session.getScratchPath", { sessionId });
    const root = resolve(options.dataDir, "scratch");
    const within = (base: string, target: string) => {
      const rel = relative(base, target);
      return !!rel && !rel.startsWith("..") && !isAbsolute(rel);
    };
    if (typeof path !== "string" || !within(root, resolve(path))) {
      return failure("INVALID_ARGUMENT", "Invalid video output directory.");
    }
    await mkdir(path, { recursive: true });
    const realRoot = await realpath(root);
    const realDir = await realpath(path);
    if (!within(realRoot, realDir)) {
      return failure("INVALID_ARGUMENT", "Invalid video output directory.");
    }
    signal.throwIfAborted();
    const { session } = await host.call<{ session?: { projectPath?: string } }>("session.get", {
      id: sessionId,
      messageLimit: 1,
    });
    if (!session) return failure("SESSION_NOT_FOUND", "The video session no longer exists.");

    try {
      const loadImages = imageInputLoader({
        dataDir: options.dataDir,
        scratchPath: realDir,
        projectPath: studio ?? session.projectPath,
      });
      const images: StudioMediaFile[] = [];
      let imageBytes = 0;
      for (const ref of input.images ?? []) {
        signal.throwIfAborted();
        const [image] = await loadImages([ref]);
        if (!image || (imageBytes += image.bytes.length) > 64 * 1024 * 1024) return failure("MEDIA_INPUT_INVALID", "Images exceed 64 MiB.");
        images.push(image);
      }
      const load = mediaInputLoader({ dataDir: options.dataDir, scratchPath: realDir, projectPath: studio ?? session.projectPath, imageBytes, signal });
      const audio = input.audio?.length ? await load(input.audio, false) : undefined;
      const videos = input.videos?.length ? await load(input.videos, true) : undefined;
      signal.throwIfAborted();

      const outcome = await runStarAiStudioGeneration(
        starAi.studioMedia,
        {
          kind: "video",
          model: input.model,
          prompt: input.prompt,
          aspectRatio: input.aspectRatio,
          resolution: input.resolution,
          seconds: input.seconds,
          images,
          audio,
          videos,
        },
        signal,
      );
      const first = outcome.files[0];
      if (!first) return failure("MEDIA_INVALID_RESPONSE", "StarAI returned no video file.");
      const target = join(realDir, `generated-video-${randomUUID()}.${first.extension}`);
      await writeFile(target, first.bytes, { flag: "wx" });
      const mediaUrl = generatedMediaUrlFromScratchRoot(realRoot, target) ?? undefined;
      return {
        ok: true,
        isError: false,
        content: {
          kind: "generated-video",
          providerId: STARAI_PROVIDER_ID,
          modelId: outcome.model,
          result: {
            status: "succeeded",
            path: target,
            ...(mediaUrl ? { mediaUrl } : {}),
            mimeType: first.mimeType,
            model: outcome.model,
            generationId: outcome.id,
            ...(outcome.billedAmount !== undefined ? { billedAmount: outcome.billedAmount } : {}),
          },
        },
      };
    } catch (error) {
      const code =
        error && typeof error === "object" && "errorCode" in error && typeof error.errorCode === "string"
          ? error.errorCode
          : "MEDIA_GENERATION_FAILED";
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Video generation failed.";
      return failure(code, message);
    }
  };
}
