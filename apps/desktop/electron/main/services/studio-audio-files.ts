import { randomUUID } from "node:crypto";
import { mkdir, open, realpath, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GENERATED_MEDIA_MAX_BYTES } from "@pi-desktop/shared";
import { generatedMediaUrlFromScratchRoot } from "./star-ai-media-url";

export async function audioDirectory(dataDir: string, sessionId: string, path: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(sessionId) || resolve(path) !== resolve(dataDir, "scratch", sessionId)) {
    throw new Error("Invalid audio output directory");
  }
  await mkdir(path, { recursive: true });
  const root = join(await realpath(dataDir), "scratch");
  const actual = await realpath(path);
  if (actual !== join(root, sessionId)) throw new Error("Invalid session directory");
  return { path: actual, root };
}

const formats = new Map([
  ["audio/mpeg", "mp3"], ["audio/mp3", "mp3"], ["audio/wav", "wav"], ["audio/x-wav", "wav"],
  ["audio/ogg", "ogg"], ["application/ogg", "ogg"], ["audio/opus", "ogg"], ["video/mp4", "mp4"],
  ["audio/mp4", "m4a"], ["audio/flac", "flac"],
]);

// The server may intentionally return octet-stream when the CDN omits MIME.
// Inspect the container before exposing it to the local media protocol.
export function detectAudioType(bytes: Buffer, mime: string) {
  const header = bytes.toString("latin1", 0, 12);
  if (header.startsWith("ID3") || (bytes[0] === 255 && (bytes[1] & 0xe0) === 0xe0)) return "audio/mpeg";
  if (header.startsWith("RIFF") && header.endsWith("WAVE")) return "audio/wav";
  if (header.startsWith("OggS")) return "audio/ogg";
  if (header.startsWith("fLaC")) return "audio/flac";
  if (header.slice(4, 8) === "ftyp") return mime === "audio/mp4" || header.endsWith("M4A ") ? "audio/mp4" : "video/mp4";
  throw new Error("Invalid audio format");
}

export async function saveAudioFiles(
  dir: { path: string; root: string }, count: number, fetchAt: (index: number) => Promise<Response>,
  check: () => void, signal: AbortSignal, preview = false,
) {
  if (!Number.isInteger(count) || count < 1 || count > 8) throw new Error("Invalid audio result count");
  const paths: string[] = [];
  const files = [];
  let remaining = preview ? 5 * 1024 * 1024 : GENERATED_MEDIA_MAX_BYTES;
  try {
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      const response = await fetchAt(i);
      const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ?? "";
      const length = Number(response.headers.get("content-length") ?? 0);
      if (!response.ok || !response.body || length > remaining || (!formats.has(mime) && mime !== "application/octet-stream")) {
        await response.body?.cancel().catch(() => {});
        throw new Error("Invalid audio download");
      }
      const reader = response.body.getReader();
      let file: Awaited<ReturnType<typeof open>> | undefined;
      let bytes = 0;
      let prefix = Buffer.alloc(0);
      try {
        for (;;) {
          const { done, value } = await reader.read();
          check();
          signal.throwIfAborted();
          if (done) break;
          bytes += value.length;
          remaining -= value.length;
          if (remaining < 0) throw new Error("Audio result too large");
          if (!file) {
            prefix = Buffer.concat([prefix, value]);
            if (prefix.length < 12) continue;
            const mimeType = detectAudioType(prefix, mime);
            const ext = formats.get(mimeType);
            if (!ext || (mime !== "application/octet-stream" && ext !== formats.get(mime)) || (preview && ext !== "mp3" && ext !== "wav")) {
              throw new Error("Unexpected audio type");
            }
            const path = join(dir.path, `${preview ? "audio-preview" : "generated-audio"}-${randomUUID()}.${ext}`);
            const url = generatedMediaUrlFromScratchRoot(dir.root, path);
            if (!url || await realpath(dir.path) !== dir.path) throw new Error("Invalid audio path");
            file = await open(path, "wx", 0o600);
            paths.push(path);
            files.push({ path, url, mimeType, bytes: 0 });
            await file.writeFile(prefix, { signal });
          } else {
            await file.writeFile(value, { signal });
          }
        }
        if (!file || (length && length !== bytes)) throw new Error("Incomplete audio result");
        files[i].bytes = bytes;
      } finally {
        await reader.cancel().catch(() => {});
        await file?.close();
      }
    }
    signal.throwIfAborted();
    check();
    return files;
  } catch (error) {
    await Promise.all(paths.map(path => unlink(path).catch(() => {})));
    throw error;
  }
}
