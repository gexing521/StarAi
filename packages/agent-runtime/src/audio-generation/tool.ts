import { Type } from "typebox";

export const audioGenerationDescription =
  "Generate speech, sound effects, synchronized video audio, or music (songs and BGM) with the signed-in StarAI account. No API key or MCP setup. " +
  "First call {listModels:true} for models, limits and prices. Free: listModels, searchVoices (empty string for all; paginate with offset/limit), previewVoice by ID, or taskId to resume. Use searchVoices for exact voice IDs. " +
  "For paid generation provide prompt and set confirm:true only after explicit user approval of the cost. In the prompt assign speakers with @音频1, @音频2, etc. (local recordings first, then voiceIds; six combined). " +
  "Use local files: video for sync, image for reference only without audio or voiceIds. Polling is automatic. Never resubmit on timeout; resume with taskId only.";

const path = Type.String({ minLength: 1, maxLength: 4096 });
const id = Type.String({ minLength: 1 });

export const audioGenerationParameters = {
  listModels: Type.Optional(Type.Boolean()),
  searchVoices: Type.Optional(Type.String()),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  limit: Type.Optional(Type.Integer({ minimum: 1 })),
  previewVoice: Type.Optional(id),
  taskId: Type.Optional(id),
  prompt: Type.Optional(Type.String({ minLength: 1 })),
  model: Type.Optional(Type.Union([
    Type.Literal("starai-doubao-seed-audio-1-5"),
    Type.Literal("starai-doubao-seed-audio-1-5-reference"),
    Type.Literal("starai-doubao-seed-audio-1-5-sync"),
    Type.Literal("starai-music"),
  ])),
  confirm: Type.Optional(Type.Boolean()),
  voiceIds: Type.Optional(Type.Array(id, { maxItems: 6 })),
  audio: Type.Optional(Type.Array(path, { maxItems: 6 })),
  video: Type.Optional(path),
  image: Type.Optional(path),
  returnVideo: Type.Optional(Type.Boolean()),
  outputFormat: Type.Optional(Type.Union([Type.Literal("mp3"), Type.Literal("wav"), Type.Literal("ogg_opus")])),
  lyrics: Type.Optional(Type.String()),
  instrumental: Type.Optional(Type.Boolean()),
  vocalGender: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("m"), Type.Literal("f")])),
  version: Type.Optional(Type.Union([Type.Literal("standard"), Type.Literal("creative"), Type.Literal("fast")])),
};
