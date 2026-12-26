import { Type } from "typebox";

export const imageGenerationDescription =
  "Generate or edit raster images with the configured image model or signed-in StarAI account (default gpt-image-2.6-sunburst). " +
  "All StarAI image models default to 2K. When the user requests 4K, set resolution to '4K' on each requested item, including edits. Keep the selected model and aspect ratio. " +
  "Use items for distinct prompts, count for variants (10 images total), aspectRatio for framing (e.g. 16:9), model only for an explicit StarAI choice and images for local reference paths. " +
  "Each image may incur a charge. Generate only the requested number, report partial failures and never retry automatically. Use returned local paths without duplicating the chat previews as Markdown.";
export const imageGenerationParameters = {
  items: Type.Array(
    Type.Object({
      prompt: Type.String({ minLength: 1, maxLength: 32000 }),
      images: Type.Optional(
        Type.Union([
          Type.Array(Type.String({ minLength: 1, maxLength: 4096 }), { maxItems: 4 }),
          Type.Null(),
        ]),
      ),
      count: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
      aspectRatio: Type.Optional(Type.String({ minLength: 1, maxLength: 16 })),
      resolution: Type.Optional(Type.Union([
        Type.String({ pattern: "^[124][kK]$" }),
        Type.Null(),
      ], { description: "Output resolution per image. StarAI defaults to 2K. Set 4K only when requested. 1K is limited to GPT Image 2 and Gemini." })),
      model: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    }),
    { minItems: 1, maxItems: 10 },
  ),
};
