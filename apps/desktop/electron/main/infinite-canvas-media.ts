import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, realpath, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { resolveRealOpenablePath } from "@pi-desktop/host-runtime";
import { GENERATED_MEDIA_MAX_BYTES, previewMediaExtension, probeImageDimensions, resolvePreviewMediaMime } from "@pi-desktop/shared";
import type { CanvasProcess } from "./infinite-canvas-cli.ts";
import { readBounded } from "./services/read-bounded.ts";

export type MediaRoots = {
  dataDir: string;
  workspaceRoot?: string;
  attachmentRefs?: readonly string[];
  imageRefs?: readonly string[];
};
type RecordValue = Record<string, unknown>;
type Transfer = { service: CanvasProcess; current: () => void; bytes: Uint8Array<ArrayBuffer>; mime: string };
const transfers = new Map<string, Transfer>();
const importPrefix = "desktop-import:";
const fields: Record<string, RecordValue> = {
  canvas_get_nodes: { exportMedia: { type: "boolean", description: "For one media node, also copy the original to session scratch and return localPath for editing." } },
  canvas_insert_media: { localPath: { type: "string", description: "Import a finished image, video or audio file from this workspace or session scratch. For this message's uploaded images, use attachment:1, attachment:2, etc. in attachment order. Use instead of assetId/storageKey. Returns assetId and nodeId." } },
};

export function desktopCanvasSchema(name: string, schema: unknown) {
  const value = schema as { properties?: RecordValue } | undefined;
  if (!value?.properties) return schema ?? { type: "object", properties: {} };
  const properties = { ...value.properties, ...fields[name] };
  // The CLI supports independent clients choosing a target. Desktop already
  // pins it, but older tool calls can still supply the matching ID.
  const routing = properties.projectId;
  if (routing && typeof routing === "object") {
    properties.projectId = { ...routing, description: "Omit this field. Desktop automatically binds the current board. Never guess an ID." };
  }
  return { ...value, properties };
}

/** A GET can consume a pending transfer exactly once; it cannot name a file. */
export function consumeCanvasMedia(id: string, service: CanvasProcess) {
  const item = transfers.get(id);
  if (!item || item.service !== service) return new Response(null, { status: 404 });
  transfers.delete(id);
  item.current();
  return new Response(item.bytes, { headers: {
    "content-type": item.mime, "cache-control": "no-store", "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  } });
}

function check(ok: unknown, message = "Invalid or unsupported canvas media"): asserts ok {
  if (!ok) throw new Error(message);
}

const imageTypes = new Map([[".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".webp", "image/webp"], [".gif", "image/gif"]]);
function mediaType(bytes: Uint8Array, hint: string) {
  const header = Buffer.from(bytes.subarray(0, 24)).toString("latin1");
  if (probeImageDimensions(bytes)) {
    if (header.startsWith("GIF8")) return "image/gif";
    if (header.startsWith("RIFF")) return "image/webp";
    return bytes[0] === 255 ? "image/jpeg" : "image/png";
  }
  if (header.startsWith("RIFF") && header.slice(8, 12) === "WAVE") return "audio/wav";
  if (header.startsWith("fLaC")) return "audio/flac";
  if (header.startsWith("OggS")) return hint === "video/ogg" ? hint : "audio/ogg";
  if (header.startsWith("ID3") || (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0)) return hint === "audio/aac" ? hint : "audio/mpeg";
  if (header.slice(4, 8) === "ftyp") {
    if (hint === "audio/mp4" || header.slice(8, 12) === "M4A ") return "audio/mp4";
    return hint === "video/quicktime" ? hint : "video/mp4";
  }
  if (header.startsWith("\x1aE\xdf\xa3")) return hint === "audio/webm" ? hint : "video/webm";
  throw new Error("Unsupported canvas media format");
}

async function scratchDirectory(dataDir: string, sessionId: string) {
  check(/^[\w-]+$/.test(sessionId));
  const path = join(await realpath(dataDir), "scratch", sessionId);
  await mkdir(path, { recursive: true, mode: 0o700 });
  check(await realpath(path) === path, "Invalid session scratch directory");
  return path;
}

async function readLocalMedia(path: string, roots: MediaRoots, scratch: string) {
  const attachment = /^attachments\/[a-f0-9]{64}$/.test(path) && roots.attachmentRefs?.includes(path);
  const file = attachment
    ? await resolveRealOpenablePath(basename(path), join(roots.dataDir, "attachments"))
    : await resolveRealOpenablePath(path, roots.workspaceRoot ?? scratch, [scratch]);
  check(file, "Media must be in this workspace, session scratch or attached to this prompt");
  const hint = imageTypes.get(extname(file).toLowerCase()) ?? resolvePreviewMediaMime(file)?.mimeType;
  check(hint || attachment);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat();
    check(stat.isFile() && stat.size > 0 && stat.size <= GENERATED_MEDIA_MAX_BYTES, "Invalid or oversized canvas media file");
    const bytes = new Uint8Array(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      check(bytesRead > 0);
      offset += bytesRead;
    }
    check((await handle.stat()).size === bytes.length);
    const mime = mediaType(bytes, hint ?? "");
    check(!hint || mime === hint);
    return { bytes, mime };
  } finally { await handle.close(); }
}

/** The upstream wire sees its normal storageKey or ids, never a host path. */
export async function callWithCanvasMedia(options: {
  service: CanvasProcess; sessionId: string; projectId: string; roots?: MediaRoots; signal: AbortSignal;
  name: string; args: RecordValue; current: () => void; invoke: (input: RecordValue) => Promise<unknown>;
}) {
  const { service, roots, name, current, invoke, signal } = options;
  const { localPath, exportMedia, ...args } = options.args;
  check(typeof args.storageKey !== "string" || !args.storageKey.startsWith(importPrefix));
  if (localPath === undefined && (exportMedia === undefined || exportMedia === false)) return invoke(args);
  check(roots, "Canvas media transfer unavailable");
  const scratch = await scratchDirectory(roots.dataDir, options.sessionId);
  current();
  if (localPath !== undefined) {
    check(name === "canvas_insert_media" && typeof localPath === "string" && !!localPath.trim() &&
      args.assetId === undefined && args.storageKey === undefined && exportMedia === undefined);
    const index = /^attachment:([1-9]\d*)$/.exec(localPath);
    const source = index ? roots.imageRefs?.[Number(index[1]) - 1] : localPath;
    check(source, "No such image attachment in this turn");
    const media = await readLocalMedia(source, roots, scratch);
    current();
    const id = randomUUID();
    transfers.set(id, { service, current, ...media });
    try {
      const title = args.title ?? (index ? `Reference ${index[1]}` : basename(localPath));
      return await invoke({ ...args, storageKey: importPrefix + id, title });
    } finally { transfers.delete(id); }
  }
  check(name === "canvas_get_nodes" && exportMedia === true && Array.isArray(args.ids) && args.ids.length === 1);
  const result = await invoke(args) as { content: { type: string; text: string }[] };
  current();
  const data = JSON.parse(result.content[0].text);
  const node = data?.nodes?.[0];
  check(data?.projectId === options.projectId && node && node.id === args.ids[0] && ["image", "audio", "video"].includes(node.type));
  const meta = node.metadata;
  const primary = Array.isArray(meta?.images) && meta.images.find((item: RecordValue) => item.id === meta.primaryImageId);
  const key = primary?.storageKey ?? meta?.storageKey;
  check(typeof key === "string" && /^[\w:-]{1,200}$/.test(key), "No stored original for this node");
  const collection = node.type === "image" ? "images" : "media";
  const response = await fetch(`${service.url}/api/assets/${collection}/${encodeURIComponent(key)}`, {
    redirect: "error", headers: { authorization: `Bearer ${service.token}` }, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  check(response.ok, "Canvas media is unavailable");
  const bytes = await readBounded(response, GENERATED_MEDIA_MAX_BYTES);
  const mime = mediaType(bytes, response.headers.get("content-type") ?? "");
  const extension = mime.startsWith("image/") ? mime.slice(6) : previewMediaExtension(mime);
  check(extension && mime.startsWith(`${node.type}/`));
  current();
  const output = join(scratch, `canvas-${randomUUID()}.${extension}`);
  await writeFile(output, bytes, { mode: 0o600, flag: "wx", signal });
  current();
  return { ...result, content: [{ type: "text", text: JSON.stringify({ ...data, localPath: output, mimeType: mime }) }] };
}
