import Type from "typebox";
import * as Value from "typebox/value";
import { isCanvasImage } from "./image-generation.js";
import type { StudioTurnModels } from "./types/agent.js";

const strict = { additionalProperties: false };
const id = Type.String({ pattern: "^[a-zA-Z][a-zA-Z0-9_-]{0,63}$" });
const ids = Type.Array(id, { minItems: 1, maxItems: 200, uniqueItems: true });
export const CANVAS_VIDEO_IMAGE_LIMIT = 50;
const videoSources = Type.Array(id, { minItems: 1, maxItems: CANVAS_VIDEO_IMAGE_LIMIT, uniqueItems: true,
  description: "Video only: ordered reference image node IDs for one clip. Use instead of source, never together." });
const title = Type.String({ minLength: 1, maxLength: 120 });
const text = Type.String({ minLength: 1, maxLength: 8000 });
const point = Type.Number({ minimum: -1000000, maximum: 1000000 });
const writing = Type.Union([Type.Literal("text"), Type.Literal("shot")]);
const media = Type.Union([Type.Literal("image"), Type.Literal("video"), Type.Literal("voice"), Type.Literal("music")]);
const ratio = Type.String({ pattern: "^(16:9|9:16|1:1|4:3|3:4)$" });
const edge = Type.Object({ from: id, to: id }, strict);
const edges = Type.Array(edge, { maxItems: 600 });
const action = Type.Union([
  Type.Object({ op: Type.Literal("create"), id, kind: writing, title, text }, strict),
  Type.Object({ op: Type.Literal("update"), id, title: Type.Optional(title), text: Type.Optional(text) }, strict),
  Type.Object({ op: Type.Literal("move"), id, x: point, y: point }, strict),
  Type.Object({ op: Type.Literal("layout"), ids, direction: Type.Union([Type.Literal("row"), Type.Literal("column"), Type.Literal("grid")]) }, strict),
  Type.Object({ op: Type.Union([Type.Literal("connect"), Type.Literal("disconnect")]), from: id, to: id }, strict),
  Type.Object({ op: Type.Union([Type.Literal("remove"), Type.Literal("select")]), ids }, strict),
  Type.Object({ op: Type.Literal("generate"), id, kind: media, title, prompt: text, source: Type.Optional(id),
    sources: Type.Optional(videoSources),
    seconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 45 })), ratio: Type.Optional(ratio), instrumental: Type.Optional(Type.Boolean()) }, strict),
]);
export const CanvasApplySchema = Type.Object({ actions: Type.Array(action, { minItems: 1, maxItems: 64 }) }, strict);
export type CanvasAction = Type.Static<typeof action>;
export type CanvasGenerate = Extract<CanvasAction, { op: "generate" }>;
export type CanvasEdge = Type.Static<typeof edge>;
export function validCanvasBatch(value: unknown): value is Type.Static<typeof CanvasApplySchema> {
  if (!Value.Check(CanvasApplySchema, value)) return false;
  const jobs = value.actions.filter(item => item.op === "generate");
  return jobs.length <= 10 && jobs.every(job => !job.sources || (job.kind === "video" && job.source === undefined));
}

const node = { id, kind: Type.Union([writing, media]), title, x: point, y: point };
const path = Type.String({ maxLength: 128 });
const savedNode = Type.Object({ ...node, text: Type.Optional(text), path: Type.Optional(path) }, strict);
const documentSchema = Type.Object({ version: Type.Literal(1), nodes: Type.Array(savedNode, { maxItems: 200 }), edges,
  hidden: Type.Array(path, { maxItems: 2000, uniqueItems: true }) }, strict);
export type CanvasDocument = Type.Static<typeof documentSchema>;
export type CanvasNode = Type.Static<typeof savedNode>;
export function canvasFileKind(value: unknown) {
  if (isCanvasImage(value)) return "image";
  if (typeof value !== "string") return;
  if (/^Canvas\/video-\d{13}-[0-9a-f-]{36}\.(mp4|webm|mov)$/u.test(value)) return "video";
  if (/^Canvas\/(voice|music)-\d{13}-[0-9a-f-]{36}\.(mp3|wav|ogg|m4a|flac)$/u.test(value)) return value.startsWith("Canvas/voice-") ? "voice" : "music";
}
export function validCanvasDocument(value: unknown): value is CanvasDocument {
  if (!Value.Check(documentSchema, value)) return false;
  const seen = new Set(value.nodes.map(n => n.id));
  const paths = new Set(value.hidden);
  return seen.size === value.nodes.length && value.hidden.every(p => !!canvasFileKind(p)) && value.nodes.every(n => {
    if (!n.title.trim() || !Number.isFinite(n.x) || !Number.isFinite(n.y)) return false;
    if (n.kind === "text" || n.kind === "shot") return !!n.text?.trim() && n.path === undefined;
    if (n.text !== undefined || !n.path || paths.has(n.path) || canvasFileKind(n.path) !== n.kind) return false;
    paths.add(n.path);
    return true;
  }) && value.edges.every(e => e.from !== e.to && seen.has(e.from) && seen.has(e.to));
}

const sessionId = Type.String({ minLength: 1, maxLength: 256 });
const owner = { sessionId, projectPath: Type.String({ minLength: 1, maxLength: 4096 }) };
const turnSchema = Type.Object({ ...owner, requestId: id, instruction: text, ratio,
  models: Type.Object({ providerId: sessionId, modelId: sessionId, image: sessionId, video: sessionId, voice: sessionId }, strict),
  nodes: Type.Array(Type.Object({ ...node, text: Type.Optional(text), status: Type.Union([Type.Literal("ready"), Type.Literal("failed")]) }, strict), { maxItems: 200 }),
  edges, selection: Type.Array(id, { maxItems: 200 }),
  history: Type.Array(Type.Object({ user: text, reply: text }, strict), { maxItems: 8 }),
}, strict);
export type CanvasTurn = Type.Static<typeof turnSchema>;
export function validCanvasTurn(value: unknown): value is CanvasTurn {
  return Value.Check(turnSchema, value) && !!value.instruction.trim() && JSON.stringify(value).length <= 180000;
}
export type CanvasAnswer = { reply: string; actions: CanvasAction[]; tokens?: number };
export type CanvasOwner = Pick<CanvasTurn, "sessionId" | "projectPath">;
export type CanvasFileRequest = CanvasOwner & { document?: CanvasDocument; revision?: string | null };
export type CanvasFileResult = { document?: CanvasDocument; revision: string | null };
export type CanvasMediaRequest = CanvasOwner & { kind: "video" | "voice" | "music"; model: string; prompt: string;
  reference?: string; references?: string[]; ratio?: string; seconds?: number; instrumental?: boolean };
export type CanvasQuote = { token: string; price: number; unit: "request" | "second"; resolution?: string; seconds?: number };
export type CanvasRender = CanvasOwner & { token: string };
export function canvasModel(kind: CanvasGenerate["kind"], models: Pick<StudioTurnModels, "image" | "video" | "voice">) {
  return kind === "music" ? "starai-music" : models[kind];
}
