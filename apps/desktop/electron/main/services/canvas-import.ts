import { randomUUID } from "node:crypto";
import { constants, copyFile, lstat, open, realpath, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative } from "node:path";
import {
  canvasFileKind, canvasImageDirectory, type CanvasImportedItem, type CanvasImportRequest,
} from "@pi-desktop/shared";
import { consumeComposerPickerSelection } from "../composer-picker";
import { starAiError } from "../star-ai-session";
import { canvasProject, checkCanvasDirectory, type CanvasHost } from "./canvas-project";

const MAX_IMPORT_ITEMS = 12;
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_AUDIO_BYTES = 64 * 1024 * 1024;
const MAX_VIDEO_BYTES = 256 * 1024 * 1024;
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_TEXT_CHARS = 7800;

const IMAGE_EXT = new Map([
  [".png", "png"], [".jpg", "jpg"], [".jpeg", "jpeg"], [".webp", "webp"],
]);
const VIDEO_EXT = new Map([
  [".mp4", "mp4"], [".mov", "mov"], [".webm", "webm"],
]);
const VOICE_EXT = new Map([
  [".mp3", "mp3"], [".wav", "wav"], [".ogg", "ogg"], [".m4a", "m4a"], [".flac", "flac"],
]);
const MIME_EXT = new Map([
  ["image/png", ".png"], ["image/jpeg", ".jpg"], ["image/webp", ".webp"],
  ["video/mp4", ".mp4"], ["video/quicktime", ".mov"], ["video/webm", ".webm"],
  ["audio/mpeg", ".mp3"], ["audio/mp3", ".mp3"], ["audio/wav", ".wav"], ["audio/x-wav", ".wav"],
  ["audio/ogg", ".ogg"], ["audio/mp4", ".m4a"], ["audio/x-m4a", ".m4a"], ["audio/flac", ".flac"],
  ["text/plain", ".txt"], ["text/markdown", ".md"],
]);
const TEXT_EXT = new Set([
  ".md", ".markdown", ".txt", ".json", ".jsonl", ".yaml", ".yml", ".toml", ".csv", ".tsv",
  ".srt", ".vtt", ".lrc", ".xml", ".html", ".css", ".js", ".jsx", ".ts", ".tsx", ".mjs",
  ".cjs", ".py", ".go", ".rs", ".java", ".kt", ".swift", ".c", ".cpp", ".h", ".sh", ".sql",
]);

function cleanTitle(raw: string | undefined, fallback: string): string {
  const base = (raw ? basename(raw.replace(/\\/g, "/")) : "").replace(/\p{Cc}/gu, "").trim();
  return (base || fallback).slice(0, 120);
}

function classifyExt(name?: string, mimeType?: string) {
  const rawExt = name ? extname(name).toLowerCase() : "";
  const mime = mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  const ext = rawExt || MIME_EXT.get(mime) || "";
  if (IMAGE_EXT.has(ext)) return { kind: "image" as const, ext: IMAGE_EXT.get(ext)!, maxBytes: MAX_IMAGE_BYTES };
  if (VIDEO_EXT.has(ext)) return { kind: "video" as const, ext: VIDEO_EXT.get(ext)!, maxBytes: MAX_VIDEO_BYTES };
  if (VOICE_EXT.has(ext)) return { kind: "voice" as const, ext: VOICE_EXT.get(ext)!, maxBytes: MAX_AUDIO_BYTES };
  if (TEXT_EXT.has(ext) || mime.startsWith("text/") || mime === "application/json") {
    return { kind: "text" as const, ext: ext || "txt", maxBytes: MAX_TEXT_BYTES };
  }
  return null;
}

function decodeTextItem(bytes: Uint8Array, title: string): CanvasImportedItem {
  const sample = bytes.subarray(0, Math.min(bytes.byteLength, 8192));
  if (sample.includes(0)) throw starAiError("MEDIA_INPUT_INVALID", "Binary file is not supported.");
  const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\r\n?/g, "\n").trim();
  if (!decoded) throw starAiError("MEDIA_INPUT_INVALID", "Empty text file.");
  const chars = Array.from(decoded);
  const truncated = chars.length > MAX_TEXT_CHARS;
  const text = truncated ? `${chars.slice(0, MAX_TEXT_CHARS).join("")}\n…` : decoded;
  return { kind: "text", title, text, ...(truncated ? { truncated: true } : {}) };
}

async function readSafeDiskBytes(filePath: string, maxBytes: number): Promise<Uint8Array> {
  const resolved = await realpath(filePath);
  const info = await lstat(resolved);
  if (!info.isFile() || info.isSymbolicLink()) throw starAiError("MEDIA_INPUT_INVALID", "Invalid file.");
  if (info.size <= 0) throw starAiError("MEDIA_INPUT_INVALID", "Empty file.");
  if (info.size > maxBytes) throw starAiError("IMAGE_INPUT_TOO_LARGE", "File exceeds canvas import limit.");
  const handle = await open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

export function canvasImportHandler(getHost: CanvasHost) {
  return async (input: unknown, senderId: number): Promise<CanvasImportedItem[]> => {
    const request = (input ?? {}) as Partial<CanvasImportRequest>;
    const { root, dir, check } = await canvasProject(getHost, request as CanvasImportRequest);
    const pickedPaths = request.token !== undefined ? consumeComposerPickerSelection(request.token, senderId) : [];
    const projectRelPaths = Array.isArray(request.projectFiles) ? request.projectFiles : [];
    const inlineFiles = Array.isArray(request.files) ? request.files : [];
    const total = pickedPaths.length + projectRelPaths.length + inlineFiles.length;
    if (!total || total > MAX_IMPORT_ITEMS) {
      throw starAiError("INVALID_ARGUMENT", "Select between 1 and 12 files.");
    }

    const projectDiskPaths: { fullPath: string; displayName: string }[] = [];
    for (const rel of projectRelPaths) {
      if (typeof rel !== "string" || !rel.trim() || rel.length > 1024 || isAbsolute(rel) || rel.includes("\0")) {
        throw starAiError("INVALID_ARGUMENT", "Invalid project file path.");
      }
      const candidate = join(root, rel);
      const resolved = await realpath(candidate).catch(() => {
        throw starAiError("CANVAS_REFERENCE_UNAVAILABLE", "Project file not found.");
      });
      const inside = relative(root, resolved);
      if (!inside || inside.startsWith("..") || isAbsolute(inside)) {
        throw starAiError("PERMISSION_DENIED", "File is outside the active canvas project.");
      }
      projectDiskPaths.push({ fullPath: resolved, displayName: basename(rel) });
    }

    const out: CanvasImportedItem[] = [];
    let ensuredDir = false;
    const ensureCanvasDir = async () => {
      if (!ensuredDir) {
        await checkCanvasDirectory(dir, true);
        ensuredDir = true;
      }
    };

    const diskSources = [
      ...pickedPaths.map(fullPath => ({ fullPath, displayName: basename(fullPath) })),
      ...projectDiskPaths,
    ];

    for (const { fullPath, displayName } of diskSources) {
      const spec = classifyExt(displayName);
      if (!spec) throw starAiError("MEDIA_INPUT_INVALID", "Unsupported file format.");
      const title = cleanTitle(displayName, `${spec.kind}.${spec.ext}`);
      if (spec.kind === "text") {
        const bytes = await readSafeDiskBytes(fullPath, spec.maxBytes);
        out.push(decodeTextItem(bytes, title));
        continue;
      }
      const resolved = await realpath(fullPath);
      const info = await lstat(resolved);
      if (!info.isFile() || info.isSymbolicLink() || info.size <= 0) {
        throw starAiError("MEDIA_INPUT_INVALID", "Invalid media file.");
      }
      if (info.size > spec.maxBytes) {
        throw starAiError("IMAGE_INPUT_TOO_LARGE", "Media file exceeds canvas size limit.");
      }
      await check();
      await ensureCanvasDir();
      const relPath = `${canvasImageDirectory}/${spec.kind}-${Date.now()}-${randomUUID()}.${spec.ext}`;
      if (canvasFileKind(relPath) !== spec.kind) throw starAiError("MEDIA_INPUT_INVALID", "Invalid media extension.");
      await copyFile(resolved, join(root, relPath), constants.COPYFILE_EXCL);
      out.push({ kind: spec.kind, title, path: relPath });
    }

    for (const [index, entry] of inlineFiles.entries()) {
      if (!entry || typeof entry !== "object") throw starAiError("INVALID_ARGUMENT", "Invalid file payload.");
      const payload: unknown = entry.data;
      const raw = payload instanceof Uint8Array
        ? payload
        : payload instanceof ArrayBuffer
          ? new Uint8Array(payload)
          : ArrayBuffer.isView(payload)
            ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
            : null;
      if (!raw || raw.byteLength <= 0) throw starAiError("MEDIA_INPUT_INVALID", "Empty file payload.");
      const spec = classifyExt(entry.name, entry.mimeType);
      if (!spec) throw starAiError("MEDIA_INPUT_INVALID", "Unsupported pasted file format.");
      if (raw.byteLength > spec.maxBytes) throw starAiError("IMAGE_INPUT_TOO_LARGE", "Pasted file is too large.");
      const title = cleanTitle(entry.name, `${spec.kind}-${index + 1}.${spec.ext}`);
      if (spec.kind === "text") {
        out.push(decodeTextItem(raw, title));
        continue;
      }
      await check();
      await ensureCanvasDir();
      const relPath = `${canvasImageDirectory}/${spec.kind}-${Date.now()}-${randomUUID()}.${spec.ext}`;
      if (canvasFileKind(relPath) !== spec.kind) throw starAiError("MEDIA_INPUT_INVALID", "Invalid media extension.");
      await writeFile(join(root, relPath), raw, { flag: "wx", mode: 0o600 });
      out.push({ kind: spec.kind, title, path: relPath });
    }

    await check();
    return out;
  };
}
