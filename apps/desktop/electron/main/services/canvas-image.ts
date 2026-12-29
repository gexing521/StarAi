import { randomUUID } from "node:crypto";
import { access, constants, lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  canvasImageDirectory, imageGenerationItems, isCanvasImage, STARAI_STUDIO_IMAGE_MODELS,
  type CanvasImageRequest, type SessionSummary,
} from "@pi-desktop/shared";
import type { HostProcess } from "../host-process";
import type { StarAiAccount } from "../star-ai-account";
import { starAiError } from "../star-ai-session";
import { imageInputLoader } from "./image-inputs";
import { runStarAiStudioGeneration } from "./star-ai-studio-media";

export type CanvasHost = () => Pick<HostProcess, "call"> | null;

function parseRequest(input: unknown) {
  const { sessionId, prompt, model, aspectRatio, reference } = (input ?? {}) as Partial<CanvasImageRequest>;
  if (typeof sessionId !== "string" || !sessionId || sessionId.length > 256 || /^(remote|native-pi):/.test(sessionId)
    || typeof prompt !== "string" || !prompt.trim() || prompt.length > 8000
    || !model || !STARAI_STUDIO_IMAGE_MODELS.some(id => id === model)
    || typeof aspectRatio !== "string" || !["16:9", "9:16", "1:1", "4:3", "3:4"].includes(aspectRatio)
    || (reference !== undefined && !isCanvasImage(reference))) {
    throw starAiError("INVALID_ARGUMENT", "Invalid canvas request.");
  }
  return { sessionId, prompt: prompt.trim(), model, aspectRatio, reference };
}

async function verifyDirectory(dir: string) {
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(dir) !== dir) {
    throw starAiError("INVALID_ARGUMENT", "Invalid canvas directory.");
  }
  await access(dir, constants.W_OK);
}

export function canvasImageHandler(getHost: CanvasHost, account: Pick<StarAiAccount, "isSignedIn" | "studioMedia">) {
  const busy = new Set<string>();
  return async (input: unknown) => {
    const { sessionId, prompt, model, aspectRatio, reference } = parseRequest(input);
    const host = getHost();
    if (!host || busy.has(sessionId)) throw starAiError("CANVAS_BUSY", "Canvas unavailable or busy.");
    busy.add(sessionId);
    try {
      async function project() {
        const { session } = await host!.call<{ session?: SessionSummary }>("session.get", { id: sessionId, messageLimit: 1 });
        const caps = session?.capabilities;
        if (host !== getHost() || !session || session.id !== sessionId || session.remoteWorkspace || session.worktree
          || (session.source && session.source !== "desktop") || (session.sessionKind && session.sessionKind !== "direct")
          || session.scheduledRun || session.mode !== "agent" || session.permissionMode !== "auto"
          || !session.projectPath || !isAbsolute(session.projectPath) || caps?.canPrompt === false || caps?.canUseLocalTools === false
          || caps?.canReadWorkspace === false || caps?.canConfigureModel === false) {
          throw starAiError("PERMISSION_DENIED", "Local canvas session required.");
        }
        return realpath(session.projectPath);
      }
      const root = await project();
      if (!await account.isSignedIn()) throw starAiError("STARAI_LOGIN_REQUIRED", "Sign in to StarAI.");
      const args = { items: [{ prompt, model, aspectRatio, ...(reference ? { images: [reference] } : {}) }] };
      imageGenerationItems(args);
      const gate = await host.call<{ ok: boolean }>("tools.execute", {
        sessionId, mode: "agent", toolName: "GenerateImages", toolCallId: randomUUID(), args,
      });
      if (!gate.ok || await project() !== root) throw starAiError("PERMISSION_DENIED", "Canvas request denied.");
      const dir = join(root, canvasImageDirectory);
      await mkdir(dir, { recursive: true });
      await verifyDirectory(dir);
      let images;
      if (reference) {
        const file = join(root, reference);
        if (await realpath(file) !== file || !(await lstat(file)).isFile()) throw starAiError("INVALID_ARGUMENT", "Invalid reference.");
        images = await imageInputLoader({ projectPath: dir, scratchPath: dir, dataDir: dir })([file]);
      }
      const result = await runStarAiStudioGeneration(account.studioMedia, { kind: "image", model, prompt, aspectRatio, images }, new AbortController().signal);
      const file = result.files[0];
      if (!file || await project() !== root) throw starAiError("CANVAS_OUTPUT_UNAVAILABLE", "Check generation history before retrying.");
      const path = `${canvasImageDirectory}/image-${Date.now()}-${randomUUID()}.${file.extension}`;
      if (!isCanvasImage(path)) throw starAiError("MEDIA_INVALID_RESPONSE", "Unsupported image type.");
      await verifyDirectory(dir);
      await writeFile(join(root, path), file.bytes, { flag: "wx" });
      return path;
    } finally {
      busy.delete(sessionId);
    }
  };
}
