import { createContext, useContext, useEffect, useState } from "react";
import type { FsImageDataUrlResult } from "@pi-desktop/shared";
import { sessionAllows } from "./remote-session-safety";
import { useSlotSessionId } from "../plugins/renderer-slots/use-slots";
import { api } from "./api";
import { useAppStore } from "../stores/app-store";

export type ImagePreviewOptions = {
  /** Maximum pixel edge for inline previews/thumbnails; omit for full resolution. */
  maxEdge?: number;
  /** Defer IPC reads while far outside the transcript viewport. */
  enabled?: boolean;
};

export const ImagePreviewOptionsContext = createContext<ImagePreviewOptions>({});

/**
 * Module-level cache so revisiting the same message does not re-read the
 * file. The key includes workspace, MIME, and scale context so a reference
 * cannot show stale bytes or serve a thumbnail where full resolution is needed.
 */
const dataUrlCache = new Map<string, string>();
const DATA_URL_CACHE_ENTRIES = 240;
const DATA_URL_CACHE_MAX_BYTES = 40 * 1024 * 1024;
let dataUrlCacheBytes = 0;

const inFlightRequests = new Map<string, Promise<FsImageDataUrlResult | null>>();

const IMAGE_ASPECT_CACHE_ENTRIES = 500;
const imageAspectRatioCache = new Map<string, number>();
const imageSourceMimeCache = new Map<string, string>();

const defaultFsReadImageDataUrl = api.fsReadImageDataUrl;

export type ReferencedImageLoadStatus = "idle" | "loading" | "ready" | "error";

export type ReferencedImagePreviewState = {
  dataUrl: string | null;
  status: ReferencedImageLoadStatus;
  sourceMime?: string;
};

function cacheKey(
  workspaceRoot: string | null,
  ref: string,
  mimeType?: string,
  localReference?: string,
  maxEdge?: number,
): string {
  return `${workspaceRoot ?? ""}\u0000${ref}\u0000${mimeType ?? ""}\u0000${localReference ?? ""}\u0000${maxEdge ?? ""}`;
}

function touchDataUrlCache(key: string): string | undefined {
  const existing = dataUrlCache.get(key);
  if (existing === undefined) return undefined;
  dataUrlCache.delete(key);
  dataUrlCache.set(key, existing);
  return existing;
}

function rememberDataUrl(key: string, dataUrl: string) {
  const existing = dataUrlCache.get(key);
  if (existing !== undefined) {
    dataUrlCacheBytes -= existing.length;
    dataUrlCache.delete(key);
  }
  dataUrlCacheBytes += dataUrl.length;
  dataUrlCache.set(key, dataUrl);
  while (
    dataUrlCache.size > DATA_URL_CACHE_ENTRIES ||
    dataUrlCacheBytes > DATA_URL_CACHE_MAX_BYTES
  ) {
    const oldest = dataUrlCache.keys().next().value;
    if (oldest === undefined) break;
    const value = dataUrlCache.get(oldest);
    if (value !== undefined) dataUrlCacheBytes -= value.length;
    dataUrlCache.delete(oldest);
  }
}

function rememberReferencedImageMimeType(
  ref: string | null | undefined,
  mimeType: string | undefined,
): void {
  const normalized = typeof ref === "string" ? ref.trim() : "";
  const cleanMime = typeof mimeType === "string" ? mimeType.trim().toLowerCase() : "";
  if (!normalized || !/^image\/[a-z0-9.+-]+$/i.test(cleanMime)) return;
  if (imageSourceMimeCache.has(normalized)) imageSourceMimeCache.delete(normalized);
  imageSourceMimeCache.set(normalized, cleanMime);
  while (imageSourceMimeCache.size > IMAGE_ASPECT_CACHE_ENTRIES) {
    const oldest = imageSourceMimeCache.keys().next().value;
    if (oldest === undefined) break;
    imageSourceMimeCache.delete(oldest);
  }
}

export function getCachedReferencedImageMimeType(ref: string | null | undefined): string | undefined {
  const normalized = typeof ref === "string" ? ref.trim() : "";
  return normalized ? imageSourceMimeCache.get(normalized) : undefined;
}

export function rememberReferencedImageSize(
  ref: string | null | undefined,
  width: number | undefined,
  height: number | undefined,
): number | undefined {
  const normalized = typeof ref === "string" ? ref.trim() : "";
  if (!normalized || !width || !height || !Number.isFinite(width) || !Number.isFinite(height)) {
    return undefined;
  }
  const ratio = width / height;
  if (!Number.isFinite(ratio) || ratio < 0.05 || ratio > 20) return undefined;
  if (imageAspectRatioCache.has(normalized)) imageAspectRatioCache.delete(normalized);
  imageAspectRatioCache.set(normalized, ratio);
  while (imageAspectRatioCache.size > IMAGE_ASPECT_CACHE_ENTRIES) {
    const oldest = imageAspectRatioCache.keys().next().value;
    if (oldest === undefined) break;
    imageAspectRatioCache.delete(oldest);
  }
  return ratio;
}

export function getCachedReferencedImageAspectRatio(ref: string | null | undefined): number | undefined {
  const normalized = typeof ref === "string" ? ref.trim() : "";
  return normalized ? imageAspectRatioCache.get(normalized) : undefined;
}

function dataUrlMimeType(dataUrl: string | undefined): string | undefined {
  if (!dataUrl) return undefined;
  return /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(dataUrl)?.[1]?.toLowerCase();
}

/**
 * Load a contained image ref into a bounded data URL while distinguishing
 * in-flight IPC loading from genuine load failures so surfaces can keep
 * aspect-ratio placeholders instead of flashing unavailable states.
 */
export function useReferencedImagePreviewState(
  ref: string | null | undefined,
  mimeType?: string,
  localReference?: string,
  options?: ImagePreviewOptions,
): ReferencedImagePreviewState {
  const inheritedOptions = useContext(ImagePreviewOptionsContext);
  const maxEdge = options && "maxEdge" in options ? options.maxEdge : inheritedOptions.maxEdge;
  const enabled = (options?.enabled ?? true) && (inheritedOptions.enabled ?? true);
  const paneSessionId = useSlotSessionId();
  const sessionId = useAppStore((s) => paneSessionId || s.activeSessionId);
  const localToolsAllowed = useAppStore((s) => {
    const id = paneSessionId || s.activeSessionId;
    return sessionAllows(s.sessions.find((item) => item.id === id) ?? (id?.startsWith("remote:") ? { id } : undefined), "canUseLocalTools");
  });
  const workspaceRoot = useAppStore((s) => localToolsAllowed ? s.workspace?.path ?? null : null);
  const normalizedRef = typeof ref === "string" ? ref.trim() : "";
  const usePreviewChannel =
    typeof maxEdge === "number" &&
    maxEdge > 0 &&
    api.fsReadImageDataUrl === defaultFsReadImageDataUrl &&
    typeof api.fsReadImagePreview === "function";
  const effectiveMaxEdge = usePreviewChannel ? maxEdge : undefined;
  const requestedKey = localToolsAllowed && normalizedRef && !/^(?:https?|data|blob):/i.test(normalizedRef)
    ? cacheKey(
      sessionId ? `${workspaceRoot ?? ""}:${sessionId}` : workspaceRoot,
      normalizedRef,
      mimeType,
      localReference,
      effectiveMaxEdge,
    )
    : null;
  const [resolved, setResolved] = useState<{
    key: string;
    dataUrl: string | null;
    status: ReferencedImageLoadStatus;
    sourceMime?: string;
  }>({
    key: "",
    dataUrl: null,
    status: "idle",
  });
  useEffect(() => {
    if (!requestedKey) {
      setResolved({ key: "", dataUrl: null, status: "idle" });
      return;
    }
    const cached = touchDataUrlCache(requestedKey);
    if (cached !== undefined) {
      setResolved({
        key: requestedKey,
        dataUrl: cached,
        status: "ready",
        sourceMime: getCachedReferencedImageMimeType(normalizedRef) ?? dataUrlMimeType(cached),
      });
      return;
    }
    if (!enabled) return;
    let current = true;
    setResolved({ key: requestedKey, dataUrl: null, status: "loading" });
    let pending = inFlightRequests.get(requestedKey);
    if (!pending) {
      const request = effectiveMaxEdge
        ? api.fsReadImagePreview(normalizedRef, effectiveMaxEdge, mimeType, sessionId, localReference)
        : api.fsReadImageDataUrl(normalizedRef, mimeType, sessionId, localReference);
      pending = request
        .then((result) => result)
        .catch(() => null)
        .finally(() => {
          inFlightRequests.delete(requestedKey);
        });
      inFlightRequests.set(requestedKey, pending);
    }
    void pending.then((result) => {
      if (result && result.kind === "image" && result.dataUrl) {
        const sourceMime = result.sourceMime ?? (result.downscaled ? mimeType : undefined) ?? dataUrlMimeType(result.dataUrl);
        rememberDataUrl(requestedKey, result.dataUrl);
        rememberReferencedImageSize(normalizedRef, result.width, result.height);
        rememberReferencedImageMimeType(normalizedRef, sourceMime);
        if (current) {
          setResolved({
            key: requestedKey,
            dataUrl: result.dataUrl,
            status: "ready",
            sourceMime,
          });
        }
      } else if (current && result?.kind === "tooLarge" && result.previewUrl?.startsWith("pi-media://preview/")) {
        // Opaque stream grants are session scoped and can expire. Never keep one in the data URL cache.
        setResolved({ key: requestedKey, dataUrl: result.previewUrl, status: "ready", sourceMime: result.sourceMime });
      } else if (current) {
        setResolved({ key: requestedKey, dataUrl: null, status: "error" });
      }
    });
    return () => {
      current = false;
    };
  }, [requestedKey, normalizedRef, mimeType, sessionId, localReference, effectiveMaxEdge, enabled]);
  if (!requestedKey) {
    return { dataUrl: null, status: normalizedRef ? "error" : "idle" };
  }
  const cached = dataUrlCache.get(requestedKey);
  if (cached !== undefined) {
    return {
      dataUrl: cached,
      status: "ready",
      sourceMime: getCachedReferencedImageMimeType(normalizedRef) ?? dataUrlMimeType(cached),
    };
  }
  if (!enabled) {
    return { dataUrl: null, status: "idle", sourceMime: getCachedReferencedImageMimeType(normalizedRef) };
  }
  if (resolved.key === requestedKey) {
    return {
      dataUrl: resolved.dataUrl,
      status: resolved.status,
      sourceMime: resolved.sourceMime ?? getCachedReferencedImageMimeType(normalizedRef),
    };
  }
  return {
    dataUrl: null,
    status: "loading",
    sourceMime: getCachedReferencedImageMimeType(normalizedRef),
  };
}

/**
 * Load a contained image ref into a bounded data URL. Host containment
 * (workspace, scratch, attachments) is the gate; failures resolve to null.
 */
export function useReferencedImageDataUrl(
  ref: string | null | undefined,
  mimeType?: string,
  localReference?: string,
  options?: ImagePreviewOptions,
): string | null {
  return useReferencedImagePreviewState(ref, mimeType, localReference, options).dataUrl;
}
