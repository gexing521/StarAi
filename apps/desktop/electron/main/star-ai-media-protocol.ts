import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { app, protocol, type CustomScheme } from "electron";
import { getModuleDirectory } from "./module-path";
import {
  GENERATED_MEDIA_SCHEME,
  isSafeEmployeeAvatarFilename,
  isBundledStarterPortrait,
  resolvePreviewMediaMime,
} from "@pi-desktop/shared";

import { imageMimeFor } from "@pi-desktop/host-runtime";
import { streamPreviewFile } from "./preview-stream";
export { resolvePreviewMediaMime } from "@pi-desktop/shared";

const PREVIEW_MEDIA_TOKEN_CAP = 64;

type PreviewMediaEntry = {
  realPath: string;
  mimeType: string;
};

const previewMediaTargets = new Map<string, PreviewMediaEntry>();

/**
 * Register a validated real file path behind an opaque preview URL so the
 * renderer can stream audio/video with HTTP Range seeking without exposing raw
 * filesystem paths to custom protocol parsing.
 */
export function registerPreviewMediaTarget(realPath: string, mimeType: string): string {
  if (resolvePreviewMediaMime(realPath, mimeType)?.mimeType !== mimeType) throw new Error("Unsupported preview media type");
  return registerTarget(realPath, mimeType);
}

export function registerPreviewImageTarget(realPath: string, mimeType: string): string {
  if (mimeType === "image/svg+xml" || imageMimeFor(realPath, mimeType) !== mimeType) {
    throw new Error("Unsupported raster preview type");
  }
  return registerTarget(realPath, mimeType);
}

function registerTarget(realPath: string, mimeType: string): string {
  for (const [token, entry] of previewMediaTargets) {
    if (entry.realPath === realPath && entry.mimeType === mimeType) {
      previewMediaTargets.delete(token);
      previewMediaTargets.set(token, entry);
      return `${GENERATED_MEDIA_SCHEME}://preview/${token}`;
    }
  }
  const token = randomUUID();
  previewMediaTargets.set(token, { realPath, mimeType });
  while (previewMediaTargets.size > PREVIEW_MEDIA_TOKEN_CAP) {
    const oldest = previewMediaTargets.keys().next().value;
    if (oldest) previewMediaTargets.delete(oldest);
    else break;
  }
  return `${GENERATED_MEDIA_SCHEME}://preview/${token}`;
}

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
      const bundled = isBundledStarterPortrait(filename);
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
    if (url.hostname === "preview") {
      const token = url.pathname.replace(/^\/+/, "");
      const entry = previewMediaTargets.get(token);
      if (!entry) return notFound();
      previewMediaTargets.delete(token);
      previewMediaTargets.set(token, entry);
      return streamPreviewFile(request, entry.realPath, entry.mimeType);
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
    const mime = resolvePreviewMediaMime(candidate)?.mimeType;
    if (!mime) return notFound();
    try {
      const [realRoot, realTarget] = await Promise.all([realpath(scratchRoot), realpath(candidate)]);
      const rel = relative(realRoot, realTarget);
      if (!rel || rel.startsWith("..") || isAbsolute(rel) || resolvePreviewMediaMime(realTarget)?.mimeType !== mime) return notFound();
      return streamPreviewFile(request, realTarget, mime);
    } catch {
      return notFound();
    }
  });
}
