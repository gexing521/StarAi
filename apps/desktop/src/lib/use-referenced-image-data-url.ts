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

const defaultFsReadImageDataUrl = api.fsReadImageDataUrl;

function cacheKey(
  workspaceRoot: string | null,
  ref: string,
  mimeType?: string,
  localReference?: string,
  maxEdge?: number,
): string {
  return `${workspaceRoot ?? ""}\u0000${ref}\u0000${mimeType ?? ""}\u0000${localReference ?? ""}\u0000${maxEdge ?? ""}`;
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
  const [resolved, setResolved] = useState<{ key: string; dataUrl: string | null }>({
    key: "", dataUrl: null,
  });
  useEffect(() => {
    if (!requestedKey) {
      setResolved({ key: "", dataUrl: null });
      return;
    }
    const cached = dataUrlCache.get(requestedKey);
    if (cached !== undefined) {
      setResolved({ key: requestedKey, dataUrl: cached });
      return;
    }
    if (!enabled) return;
    let current = true;
    setResolved({ key: requestedKey, dataUrl: null });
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
        rememberDataUrl(requestedKey, result.dataUrl);
        rememberReferencedImageSize(normalizedRef, result.width, result.height);
        if (current) setResolved({ key: requestedKey, dataUrl: result.dataUrl });
      } else if (current) {
        setResolved({ key: requestedKey, dataUrl: null });
      }
    });
    return () => {
      current = false;
    };
  }, [requestedKey, normalizedRef, mimeType, sessionId, localReference, effectiveMaxEdge, enabled]);
  if (!requestedKey) return null;
  const cached = dataUrlCache.get(requestedKey);
  return cached ?? (resolved.key === requestedKey ? resolved.dataUrl : null);
}
