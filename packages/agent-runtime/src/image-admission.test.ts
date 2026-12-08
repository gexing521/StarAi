import { deflateSync } from "node:zlib";
import type { Message } from "@earendil-works/pi-ai";
import { probeBase64ImageDimensions, type UiMessage } from "@pi-desktop/shared";
import { describe, expect, it, vi } from "vitest";
import {
  admitAnthropicManyImages,
  clearAnthropicImageResizeCache,
  countInlineImages,
  needsAnthropicManyImageAdaptation,
  omitOversizedImages,
  usesAnthropicManyImageLimit,
} from "./image-admission.js";
import { convertToLlm } from "./pi-runtime-messages.js";
import { toolResultFromUi } from "./runtime.js";

function pngBase64(width: number, height: number): string {
  const bytes = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(bytes);
  bytes.write("IHDR", 12, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes.toString("base64");
}

const TALL = pngBase64(780, 14182);
const NORMAL = pngBase64(1688, 1514);
const NOTICE =
  "[Image omitted: 780x14182 px exceeds the 8000 px longest-edge limit for model input.]";

describe("omitOversizedImages", () => {
  it("replaces an oversized image in a user prompt and keeps its position", () => {
    const messages: Message[] = [{
      role: "user",
      content: [
        { type: "text", text: "before" },
        { type: "image", data: TALL, mimeType: "image/png" },
        { type: "image", data: NORMAL, mimeType: "image/png" },
      ],
      timestamp: 1,
    }];
    const [user] = omitOversizedImages(messages);
    expect(user?.content).toEqual([
      { type: "text", text: "before" },
      { type: "text", text: NOTICE },
      { type: "image", data: NORMAL, mimeType: "image/png" },
    ]);
    expect(messages[0]?.content).toHaveLength(3);
    expect((messages[0]?.content as Array<{ type: string }>)[1]?.type).toBe("image");
  });

  it("returns the same array when every image is admissible", () => {
    const messages: Message[] = [
      { role: "user", content: "plain text", timestamp: 1 },
      {
        role: "user",
        content: [
          { type: "image", data: NORMAL, mimeType: "image/png" },
          { type: "image", data: "not-an-image", mimeType: "image/png" },
        ],
        timestamp: 2,
      },
    ];
    expect(omitOversizedImages(messages)).toBe(messages);
  });

  it("heals a restored session whose Read result holds an oversized image", () => {
    const row = {
      id: "tool-1",
      role: "tool",
      content: "",
      toolName: "read",
      toolCallId: "call-1",
      toolStatus: "done",
      toolResult: {
        path: "page.png",
        text: "Image file page.png (1890000 bytes, image/png); the image is attached to this result.",
        images: [{ data: TALL, mimeType: "image/png" }],
      },
    } as unknown as UiMessage;
    const restored = toolResultFromUi(row, 1);
    expect(restored.content.some((block) => block.type === "image")).toBe(true);

    const [outgoing] = convertToLlm([restored]);
    expect(outgoing?.role).toBe("toolResult");
    const content = outgoing?.content as Array<{ type: string; text?: string }>;
    expect(content.some((block) => block.type === "image")).toBe(false);
    expect(content.at(-1)).toEqual({ type: "text", text: NOTICE });
  });
});

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, "latin1");
  const body = Buffer.concat([name, data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, checksum]);
}

/** Build a minimal decodable solid-color RGBA PNG of arbitrary dimensions. */
function realPngBase64(width: number, height: number): string {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const rowSize = 1 + width * 4;
  const raw = Buffer.alloc(rowSize * height);
  // Filter byte 0 per row; fill one visible non-zero pixel per row so compression stays tiny.
  for (let y = 0; y < height; y += 1) {
    const offset = y * rowSize;
    raw[offset] = 0;
    raw[offset + 1] = 0x20;
    raw[offset + 2] = 0x60;
    raw[offset + 3] = 0xc0;
    raw[offset + 4] = 0xff;
  }
  const idat = deflateSync(raw, { level: 1 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

function imageUserMessages(count: number, data: string): Message[] {
  return Array.from({ length: count }, (_, index) => ({
    role: "user" as const,
    content: [
      { type: "text" as const, text: `frame ${index + 1}` },
      { type: "image" as const, data, mimeType: "image/png" },
    ],
    timestamp: index + 1,
  }));
}

const WIDE_HEADER = pngBase64(2560, 720);
const RESIZED_HEADER = pngBase64(2000, 563);
const CLAUDE_TARGET = { api: "anthropic-messages", modelId: "claude-opus-5-5" };

describe("admitAnthropicManyImages", () => {
  it("recognizes Anthropic/Claude targets across native, relay, and StarAI Claude groups", () => {
    expect(usesAnthropicManyImageLimit({ api: "anthropic-messages" })).toBe(true);
    expect(usesAnthropicManyImageLimit({ api: "openai-completions", modelId: "claude-opus-5-5" })).toBe(true);
    expect(usesAnthropicManyImageLimit({ provider: "anthropic", modelId: "custom-alias" })).toBe(true);
    expect(
      usesAnthropicManyImageLimit({
        api: "openai-completions",
        modelId: "opus-alias",
        providerId: "starai-managed-123",
        providerName: "claude-official",
      }),
    ).toBe(true);
    expect(usesAnthropicManyImageLimit({ api: "openai-completions", modelId: "gpt-6.2-astra" })).toBe(false);
    expect(usesAnthropicManyImageLimit({ api: "google-generative-ai", modelId: "gemini-3-pro" })).toBe(false);
  });

  it("leaves requests with 20 or fewer images untouched even when images exceed 2000 px", async () => {
    const messages = imageUserMessages(20, WIDE_HEADER);
    expect(countInlineImages(messages)).toBe(20);
    expect(needsAnthropicManyImageAdaptation(messages, CLAUDE_TARGET)).toBe(false);
    const resizer = vi.fn();
    const out = await admitAnthropicManyImages(messages, CLAUDE_TARGET, { resizer });
    expect(out).toBe(messages);
    expect(resizer).not.toHaveBeenCalled();
  });

  it("leaves non-Anthropic targets untouched even when more than 20 images exceed 2000 px", async () => {
    const messages = imageUserMessages(22, WIDE_HEADER);
    const resizer = vi.fn();
    const out = await admitAnthropicManyImages(
      messages,
      { api: "openai-completions", modelId: "gpt-6.2-astra" },
      { resizer },
    );
    expect(out).toBe(messages);
    expect(resizer).not.toHaveBeenCalled();
  });

  it("downscales only >2000 px images once total images exceed 20, preserves small images, and adds a coordinate note", async () => {
    const messages: Message[] = [
      ...imageUserMessages(20, NORMAL),
      {
        role: "toolResult",
        toolCallId: "call-21",
        toolName: "Read",
        isError: false,
        content: [
          { type: "text", text: "frame 21" },
          { type: "image", data: WIDE_HEADER, mimeType: "image/png" },
        ],
        timestamp: 21,
      },
    ];
    const resizer = vi.fn(async () => ({
      data: RESIZED_HEADER,
      mimeType: "image/png",
      originalWidth: 2560,
      originalHeight: 720,
      width: 2000,
      height: 563,
      wasResized: true,
    }));

    const out = await admitAnthropicManyImages(messages, CLAUDE_TARGET, { resizer });
    expect(resizer).toHaveBeenCalledTimes(1);
    expect(resizer).toHaveBeenCalledWith(expect.any(Buffer), "image/png", {
      maxWidth: 2000,
      maxHeight: 2000,
    });
    // Earlier <=2000 px images stay untouched by reference.
    expect(out[0]).toBe(messages[0]);
    // Original messages are never mutated.
    expect((messages[20]?.content as Array<{ data?: string }>)[1]?.data).toBe(WIDE_HEADER);

    const adaptedContent = out[20]?.content as Array<{ type: string; data?: string; text?: string }>;
    expect(adaptedContent).toEqual([
      { type: "text", text: "frame 21" },
      { type: "image", data: RESIZED_HEADER, mimeType: "image/png" },
      {
        type: "text",
        text: "[Image auto-resized from 2560x720 to 2000x563 px for Anthropic's 2000 px limit when a request has more than 20 images. Multiply coordinates by 1.28 to map to the original image.]",
      },
    ]);
  });

  it("falls back to an explicit omit notice when resizing fails so Anthropic never rejects with 400", async () => {
    const messages = imageUserMessages(21, WIDE_HEADER);
    const resizer = vi.fn(async () => null);
    const out = await admitAnthropicManyImages(messages, CLAUDE_TARGET, { resizer });
    expect(resizer).toHaveBeenCalledTimes(21);
    const content = out[0]?.content as Array<{ type: string; text?: string }>;
    expect(content).toEqual([
      { type: "text", text: "frame 1" },
      {
        type: "text",
        text: "[Image omitted: 2560x720 px exceeds Anthropic's 2000 px longest-edge limit for requests with more than 20 images, and automatic resizing was unavailable.]",
      },
    ]);
  });

  it("resizes a real 2560x720 PNG to <=2000 px via Photon WASM and reuses cached bytes on replay", async () => {
    clearAnthropicImageResizeCache();
    const widePng = realPngBase64(2560, 720);
    expect(probeBase64ImageDimensions(widePng)).toEqual({ width: 2560, height: 720 });
    const messages: Message[] = [
      ...imageUserMessages(20, NORMAL),
      {
        role: "user",
        content: [{ type: "image", data: widePng, mimeType: "image/png" }],
        timestamp: 21,
      },
    ];

    const first = await admitAnthropicManyImages(messages, CLAUDE_TARGET);
    const firstContent = first[20]?.content as Array<{ type: string; data?: string; text?: string; mimeType?: string }>;
    expect(firstContent).toHaveLength(2);
    expect(firstContent[0]?.type).toBe("image");
    const resizedDims = probeBase64ImageDimensions(firstContent[0]!.data!);
    expect(resizedDims).toEqual({ width: 2000, height: 563 });
    expect(firstContent[1]?.text).toContain("auto-resized from 2560x720 to 2000x563 px");

    // Replaying on the next turn must hit the content-hash cache and return identical bytes.
    const second = await admitAnthropicManyImages(messages, CLAUDE_TARGET);
    const secondContent = second[20]?.content as Array<{ type: string; data?: string }>;
    expect(secondContent[0]?.data).toBe(firstContent[0]?.data);
  });
});
