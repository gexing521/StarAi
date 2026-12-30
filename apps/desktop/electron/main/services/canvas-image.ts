import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  canvasImageDirectory, imageGenerationItems, isCanvasImage, MAX_IMAGE_REFERENCES, STARAI_STUDIO_ASPECT_RATIOS, STARAI_STUDIO_IMAGE_MODELS,
  type CanvasImageRequest,
} from "@pi-desktop/shared";
import type { StarAiAccount } from "../star-ai-account";
import { starAiError } from "../star-ai-session";
import { canvasProject, canvasReference, checkCanvasDirectory, type CanvasHost } from "./canvas-project";
import { imageInputLoader } from "./image-inputs";
import { runStarAiStudioGeneration } from "./star-ai-studio-media";

function parseRequest(input: unknown) {
  const { sessionId, projectPath, prompt, model, aspectRatio, reference, references } = (input ?? {}) as Partial<CanvasImageRequest>;
  if (references !== undefined && (reference !== undefined || !Array.isArray(references) || !references.length || references.length > MAX_IMAGE_REFERENCES)) {
    throw starAiError("CANVAS_IMAGE_COUNT", "Use one to four image references.");
  }
  const paths = references ? [...references] : reference === undefined ? [] : [reference];
  if (!sessionId || !projectPath || typeof prompt !== "string" || !prompt.trim() || prompt.length > 8000
    || !model || !STARAI_STUDIO_IMAGE_MODELS.some(id => id === model)
    || typeof aspectRatio !== "string" || !STARAI_STUDIO_ASPECT_RATIOS.some(r => r === aspectRatio)
    || !paths.every(isCanvasImage) || new Set(paths).size !== paths.length) {
    throw starAiError("INVALID_ARGUMENT", "Invalid canvas request.");
  }
  return { sessionId, projectPath, prompt: prompt.trim(), model, aspectRatio, paths };
}

export function canvasImageHandler(getHost: CanvasHost, account: Pick<StarAiAccount, "isSignedIn" | "studioMedia">, busy = new Set<string>()) {
  return async (input: unknown) => {
    const request = parseRequest(input);
    const { sessionId, prompt, model, aspectRatio, paths } = request;
    if (busy.has(sessionId)) throw starAiError("CANVAS_BUSY", "Canvas unavailable or busy.");
    busy.add(sessionId);
    try {
      const { host, root, dir, check } = await canvasProject(getHost, request);
      if (!await account.isSignedIn()) throw starAiError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
      const args = { items: [{ prompt, model, aspectRatio, ...(paths.length ? { images: paths } : {}) }] };
      imageGenerationItems(args);
      const gate = await host.call<{ ok: boolean }>("tools.execute", {
        sessionId, mode: "agent", toolName: "GenerateImages", toolCallId: randomUUID(), args,
      });
      if (!gate.ok) throw starAiError("PERMISSION_DENIED", "Canvas request denied.");
      await check();
      await checkCanvasDirectory(dir, true);
      const files = await Promise.all(paths.map(path => canvasReference(root, path))).catch(() => {
        throw starAiError("CANVAS_REFERENCE_UNAVAILABLE", "Check the source image files.");
      });
      const images = files.length ? await imageInputLoader({ projectPath: dir, scratchPath: dir, dataDir: dir })(files) : undefined;
      await check();
      const result = await runStarAiStudioGeneration(account.studioMedia, { kind: "image", model, prompt, aspectRatio, images }, new AbortController().signal);
      const file = result.files[0];
      if (!file) throw starAiError("CANVAS_OUTPUT_UNAVAILABLE", "Check generation history before retrying.");
      await check();
      const path = `${canvasImageDirectory}/image-${Date.now()}-${randomUUID()}.${file.extension}`;
      if (!isCanvasImage(path)) throw starAiError("MEDIA_INVALID_RESPONSE", "Unsupported image type.");
      await checkCanvasDirectory(dir, true);
      await writeFile(join(root, path), file.bytes, { flag: "wx" });
      return {
        path,
        ...(typeof result.billedAmount === "number" && Number.isFinite(result.billedAmount) && result.billedAmount >= 0
          ? { cost: result.billedAmount }
          : {}),
      };
    } finally {
      busy.delete(sessionId);
    }
  };
}
