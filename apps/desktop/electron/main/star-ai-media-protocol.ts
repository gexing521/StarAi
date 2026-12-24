import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { app, protocol, type CustomScheme } from "electron";
import { getModuleDirectory } from "./module-path";
import {
  GENERATED_MEDIA_MAX_BYTES,
  GENERATED_MEDIA_SCHEME,
  isSafeEmployeeAvatarFilename,
  EMPLOYEE_STARTER_PRESETS,
  starterPortrait,
  parseByteRange,
} from "@pi-desktop/shared";

const MIME_BY_EXT: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
};

const AVATAR_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

export const GENERATED_MEDIA_SCHEME_PRIVILEGES: CustomScheme = {
  scheme: GENERATED_MEDIA_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    stream: true,
  },
};

function notFound(): Response {
  return new Response("not found", {
    status: 404,
    headers: { "content-type": "text/plain", "x-content-type-options": "nosniff" },
  });
}

export function installGeneratedMediaProtocol(dataDir: string): void {
  const scratchRoot = resolve(dataDir, "scratch");
  protocol.handle(GENERATED_MEDIA_SCHEME, async (request) => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return notFound();
    }
    if (url.hostname === "employee-avatar") {
      const rawName = url.pathname.replace(/^\/+/, "");
      let filename = "";
      try {
        filename = decodeURIComponent(rawName);
      } catch {
        return notFound();
      }
      if (!isSafeEmployeeAvatarFilename(filename)) return notFound();
      const bundled = EMPLOYEE_STARTER_PRESETS.some((p) => starterPortrait(p.id) === filename);
      const avatarRoot = bundled
        ? join(app.isPackaged ? process.resourcesPath : join(getModuleDirectory(import.meta.url), "../../resources"), "employee-portraits")
        : join(homedir(), ".agents", "employee-avatars");
      const mime = AVATAR_MIME_BY_EXT[extname(filename).toLowerCase()];
      if (!mime) return notFound();
      let realTarget: string;
      let size: number;
      try {
        const realRoot = await realpath(avatarRoot);
        realTarget = await realpath(resolve(avatarRoot, filename));
        const rel = relative(realRoot, realTarget);
        if (!rel || rel.startsWith("..") || isAbsolute(rel)) return notFound();
        const stats = await stat(realTarget);
        if (!stats.isFile() || stats.size <= 0 || stats.size > MAX_AVATAR_BYTES) return notFound();
        size = stats.size;
      } catch {
        return notFound();
      }
      const stream = Readable.toWeb(createReadStream(realTarget)) as ReadableStream<Uint8Array>;
      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": mime,
          "content-length": String(size),
          "cache-control": "public, max-age=31536000, immutable",
          "x-content-type-options": "nosniff",
        },
      });
    }
    if (url.hostname !== "scratch") return notFound();
    const parts = url.pathname
      .split("/")
      .filter(Boolean)
      .map((part) => {
        try {
          return decodeURIComponent(part);
        } catch {
          return "";
        }
      });
    if (!parts.length || parts.some((part) => !part || part === "." || part === ".." || part.includes("/") || part.includes("\\"))) {
      return notFound();
    }
    const candidate = resolve(scratchRoot, ...parts);
    const mime = MIME_BY_EXT[extname(candidate).toLowerCase()];
    if (!mime) return notFound();
    let realRoot: string;
    let realTarget: string;
    let size: number;
    try {
      realRoot = await realpath(scratchRoot);
      realTarget = await realpath(candidate);
      const rel = relative(realRoot, realTarget);
      if (!rel || rel.startsWith("..") || isAbsolute(rel)) return notFound();
      const stats = await stat(realTarget);
      if (!stats.isFile() || stats.size <= 0 || stats.size > GENERATED_MEDIA_MAX_BYTES) return notFound();
      size = stats.size;
    } catch {
      return notFound();
    }
    const range = parseByteRange(request.headers.get("range"), size);
    const start = range?.start ?? 0;
    const end = range?.end ?? size - 1;
    const stream = Readable.toWeb(
      createReadStream(realTarget, { start, end }),
    ) as ReadableStream<Uint8Array>;
    return new Response(stream, {
      status: range ? 206 : 200,
      headers: {
        "content-type": mime,
        "content-length": String(end - start + 1),
        "accept-ranges": "bytes",
        ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff",
      },
    });
  });
}
