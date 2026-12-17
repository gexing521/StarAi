import { GENERATED_MEDIA_SCHEME, type UiMessage } from "@pi-desktop/shared";
import { toolResultPayload } from "../../../lib/tool-presentation";

/** Filter only the turn footer. Process details retain every original call. */
export function visibleAudioResults(messages: readonly UiMessage[]): UiMessage[] {
  const seen = new Set<string>();
  const results: UiMessage[] = [];
  let lastLookup = -1;
  const payloads = messages.map((message, index) => {
    const payload = toolResultPayload(message);
    if (!payload || typeof payload !== "object" || !("kind" in payload)) return null;
    if (payload.kind === "audio-models") lastLookup = index;
    return payload;
  });
  messages.forEach((message, index) => {
    const payload = payloads[index];
    if (payload?.kind === "audio-generation-error") {
      const error = parseGeneratedAudioPayload(payload);
      if (error?.kind !== "audio-generation-error") return;
      const args = message.toolArgs;
      const invalid = error.errorCode === "INVALID_ARGUMENT";
      if (invalid && index < lastLookup && args && typeof args === "object" &&
          "listModels" in args && args.listModels === true) return;
      const key = invalid ? error.errorCode : JSON.stringify([error.errorCode, error.message]);
      if (seen.has(key)) return;
      seen.add(key);
    } else if (payload?.kind !== "generated-audio" && payload?.kind !== "audio-preview") return;
    results.push(message);
  });
  return results;
}

export type GeneratedAudioMediaKind = "audio" | "video";

export type GeneratedAudioFileItem = {
  path?: string;
  trustedUrl?: string;
  mimeType?: string;
  bytes?: number;
  mediaKind: GeneratedAudioMediaKind;
  downloadName: string;
};

export type ParsedGeneratedAudioPayload =
  | {
      kind: "generated-audio" | "audio-preview";
      model?: string;
      taskId?: string;
      files: GeneratedAudioFileItem[];
    }
  | {
      kind: "audio-generation-error";
      errorCode: string;
      message: string;
    };

const VIDEO_EXT_RE = /\.(mp4|webm|mov)$/i;
const SAFE_EXT_RE = /\.[a-z0-9]{2,5}$/i;

const EXT_BY_MIME: Record<string, string> = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/flac": "flac",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

/**
 * Accept only `pi-media://scratch/...` URLs produced by the main process's
 * `generatedMediaUrlFromScratchRoot`. Rejects remote URLs, `file:`, `data:`,
 * other `pi-media` hosts, query/hash suffixes, and traversal segments.
 */
export function isTrustedGeneratedMediaUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  // URL normalizes plain and encoded dot segments before exposing pathname.
  if (!trimmed.startsWith(`${GENERATED_MEDIA_SCHEME}://scratch/`) ||
      /\/(?:\.|%2e){1,2}(?:\/|$)|[?#\u0000-\u001f]/i.test(trimmed)) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== `${GENERATED_MEDIA_SCHEME}:`) return false;
  if (parsed.hostname !== "scratch") return false;
  if (parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash) {
    return false;
  }
  const rawSegments = parsed.pathname.split("/").filter(Boolean);
  if (rawSegments.length === 0) return false;
  for (const segment of rawSegments) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return false;
    }
    if (
      !decoded ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      decoded.includes("\0")
    ) {
      return false;
    }
  }
  return true;
}

export function generatedAudioMediaKind(
  mimeType?: string,
  path?: string,
): GeneratedAudioMediaKind {
  const normalizedMime = mimeType?.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  if (normalizedMime.startsWith("video/")) return "video";
  if (normalizedMime.startsWith("audio/")) return "audio";
  if (path && VIDEO_EXT_RE.test(path.trim())) return "video";
  return "audio";
}

export function generatedAudioDownloadName(
  path: string | undefined,
  mimeType: string | undefined,
  index: number,
  isPreview = false,
): string {
  const base = path?.split(/[\\/]/).pop()?.trim();
  if (base && SAFE_EXT_RE.test(base)) return base;
  const normalizedMime = mimeType?.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  const ext = EXT_BY_MIME[normalizedMime] ?? (generatedAudioMediaKind(mimeType, path) === "video" ? "mp4" : "mp3");
  const prefix = isPreview ? "audio-preview" : "generated-audio";
  return index > 0 ? `${prefix}-${index + 1}.${ext}` : `${prefix}.${ext}`;
}

export function formatGeneratedAudioBytes(bytes: number | undefined): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function parseGeneratedAudioPayload(
  payload: unknown,
): ParsedGeneratedAudioPayload | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  if (record.kind === "audio-generation-error") {
    return {
      kind: "audio-generation-error",
      errorCode: typeof record.errorCode === "string" ? record.errorCode : "",
      message: typeof record.message === "string" ? record.message : "",
    };
  }
  if (record.kind !== "generated-audio" && record.kind !== "audio-preview") {
    return null;
  }
  const rawFiles = Array.isArray(record.files) ? record.files : [];
  const isPreview = record.kind === "audio-preview";
  const files: GeneratedAudioFileItem[] = [];
  for (const raw of rawFiles) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    const path = typeof entry.path === "string" && entry.path.trim() ? entry.path.trim() : undefined;
    const trustedUrl = isTrustedGeneratedMediaUrl(entry.url) ? entry.url.trim() : undefined;
    const mimeType =
      typeof entry.mimeType === "string" && entry.mimeType.trim()
        ? entry.mimeType.trim()
        : undefined;
    const bytes =
      typeof entry.bytes === "number" && Number.isFinite(entry.bytes) && entry.bytes >= 0
        ? entry.bytes
        : undefined;
    if (!path && !trustedUrl) continue;
    const mediaKind = generatedAudioMediaKind(mimeType, path);
    files.push({
      ...(path ? { path } : {}),
      ...(trustedUrl ? { trustedUrl } : {}),
      ...(mimeType ? { mimeType } : {}),
      ...(bytes !== undefined ? { bytes } : {}),
      mediaKind,
      downloadName: generatedAudioDownloadName(path, mimeType, files.length, isPreview),
    });
  }
  if (files.length === 0) return null;
  return {
    kind: record.kind,
    ...(typeof record.model === "string" && record.model.trim() ? { model: record.model.trim() } : {}),
    ...(typeof record.taskId === "string" && record.taskId.trim() ? { taskId: record.taskId.trim() } : {}),
    files,
  };
}
