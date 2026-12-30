import {
  canvasVideoModels, ErrorCodes, isStarAiProviderId, STARAI_STUDIO_IMAGE_MODELS, STUDIO_VOICE_MODELS,
  THINKING_LEVELS, type StudioTurnModels,
} from "@pi-desktop/shared";
import type { LocalToolHandler } from "../agent-sidecar";
import type { RuntimeProvider } from "./provider-catalog";
import type { SessionCoordination } from "./session-coordination";

function validId(id: unknown, limit = 256): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= limit && id.trim() === id && !/\p{Cc}/u.test(id);
}

/** Never spread a renderer object into launch overrides: it could carry mode or role. */
export function studioModels(input: StudioTurnModels | undefined, sessionId: string): StudioTurnModels | undefined {
  if (input === undefined) return;
  if (!input || !validId(input.providerId) || !validId(input.modelId) || !validId(input.video, 128)
    || !canvasVideoModels([input.video]).length || !STARAI_STUDIO_IMAGE_MODELS.some(id => id === input.image)
    || !STUDIO_VOICE_MODELS.some(id => id === input.voice) || /^(native-pi|remote):/.test(sessionId)) {
    throw Object.assign(new Error("Invalid canvas model selection"), { errorCode: ErrorCodes.INVALID_ARGUMENT });
  }
  const { providerId, modelId, image, video, voice, thinkingLevel } = input;
  if (thinkingLevel !== undefined && !THINKING_LEVELS.includes(thinkingLevel)) {
    throw Object.assign(new Error("Invalid canvas reasoning effort"), { errorCode: ErrorCodes.INVALID_ARGUMENT });
  }
  return { providerId, modelId, image, video, voice, ...(thinkingLevel && { thinkingLevel }) };
}

export function studioLaunch(models: StudioTurnModels | undefined, session: {
  remoteWorkspace?: unknown; projectPath?: string; capabilities?: { canConfigureModel?: boolean; canUseLocalTools?: boolean; canReadWorkspace?: boolean };
}) {
  if (!models) return undefined;
  if (session.remoteWorkspace || !session.projectPath || session.projectPath.startsWith("remote-project:")
    || session.capabilities?.canConfigureModel === false || session.capabilities?.canUseLocalTools === false
    || session.capabilities?.canReadWorkspace === false) {
    throw Object.assign(new Error("Canvas requires a local project session"), { errorCode: ErrorCodes.INVALID_ARGUMENT });
  }
  return { providerId: models.providerId, modelId: models.modelId, studio: true,
    ...(models.thinkingLevel && { thinkingLevel: models.thinkingLevel }) };
}

export function checkStudioProvider(provider: RuntimeProvider, modelId: string) {
  const offered = provider.models?.length ? provider.models.some(row => row.id === modelId) : provider.defaultModelId === modelId;
  if (!offered || provider.enabled === false || (isStarAiProviderId(provider.id) && !provider.starAiGroup?.chatModels?.includes(modelId))) {
    throw Object.assign(new Error("Canvas chat model unavailable"), { errorCode: ErrorCodes.MODEL_NOT_CONFIGURED });
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Resolve before authorization; decline mismatches rather than changing an explicit paid choice. */
export function prepareStudioMedia(active: SessionCoordination["activeTurnModel"]) {
  return (sessionId: string, tool: string, args: unknown) => {
    const turn = active(sessionId);
    const current = () => active(sessionId) === turn;
    const studio = turn?.studio;
    if (!studio || !record(args) || args.listModels === true) return { args, current };
    const model = tool === "GenerateImages" ? studio.image : tool === "GenerateVideo" ? studio.video : studio.voice;
    const mismatch = () => ({ error: { ok: false, isError: true, errorCode: "INVALID_ARGUMENT",
      content: `Canvas selected ${model}. Do not substitute a different model. Check availability and price before generation.` } });
    const conflicts = (value: unknown) => value != null && value !== "" && value !== model;
    if (tool === "GenerateImages") {
      if (!Array.isArray(args.items)) return { args, current };
      if (args.items.some(item => record(item) && conflicts(item.model))) return mismatch();
      const items = args.items.map(item => record(item) ? { ...item, model } : item);
      return { args: { ...args, items }, current };
    }
    if (tool === "GenerateAudio" && (!args.prompt || args.model === "starai-music" || args.model === "starai-doubao-seed-audio-1-5-sync"
      || args.video || args.lyrics || args.instrumental === true)) return { args, current };
    if (conflicts(args.model)) return mismatch();
    return { args: { ...args, model }, current };
  };
}

/** Discovery remains free, but must not recommend a different billing route to the Agent. */
export function studioVideoTool(active: SessionCoordination["activeTurnModel"], handler: LocalToolHandler): LocalToolHandler {
  return async input => {
    const model = active(input.sessionId)?.studio?.video;
    const response = await handler(input);
    if (!model || !response.ok || !record(response.content) || response.content.kind !== "video-models"
      || !Array.isArray(response.content.models)) return response;
    const models = response.content.models.filter(row => record(row) && row.model === model);
    return { ...response, content: { ...response.content, models, defaultModel: models.length ? model : null } };
  };
}
