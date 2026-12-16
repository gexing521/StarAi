import { Type } from "typebox";

export const videoGenerationDescription =
  "Generate a paid video with the signed-in StarAI account. First use {listModels:true} (free, no prompt) to discover the current default, models, local reference limits, ratios and USD prices. For generation provide prompt and optionally model, images, videos (MP4/MOV), audio, seconds, resolution and aspectRatio. " +
  "MiniMax H3 requires images; use GenerateImages for a missing keyframe. Grok supports text-only at 720p. seedance2.0-fast and happywan-1 bill output plus combined reference seconds (references must not exceed output); vidu-q4 requires 1–10 reference images and bills per request. Never retry failed or timed-out generation automatically.";

const paths = (maxItems: number) => Type.Optional(Type.Union([
  Type.Array(Type.String({ minLength: 1, maxLength: 4096 }), { maxItems }), Type.Null(),
]));

export const videoGenerationParameters = {
  listModels: Type.Optional(Type.Boolean()),
  prompt: Type.Optional(Type.String({ minLength: 1, maxLength: 20000 })),
  images: paths(50),
  videos: paths(10),
  audio: paths(10),
  model: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  aspectRatio: Type.Optional(Type.String({ minLength: 1, maxLength: 16 })),
  resolution: Type.Optional(Type.String({ minLength: 1, maxLength: 16 })),
  seconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 45 })),
};
