import { useLayoutEffect, useRef, useState, type RefObject } from "react";

export const MEDIA_PROXIMITY_VIDEO_SCREENS = 1;
export const MEDIA_PROXIMITY_IMAGE_SCREENS = 1.5;

type ProximityListener = (near: boolean) => void;

class TranscriptMediaProximityObserver {
  private readonly listeners = new Map<HTMLElement, ProximityListener>();
  private readonly viewport: HTMLElement;
  private readonly marginScreens: number;
  private readonly resize: ResizeObserver;
  private intersection: IntersectionObserver | null = null;
  private height = -1;

  constructor(viewport: HTMLElement, marginScreens: number) {
    this.viewport = viewport;
    this.marginScreens = marginScreens;
    this.resize = new ResizeObserver(() => {
      this.rebuildIntersection();
    });
    this.resize.observe(viewport);
    this.rebuildIntersection();
  }

  private rebuildIntersection() {
    const height = this.viewport.clientHeight;
    if (typeof IntersectionObserver === "undefined" || height === this.height) return;
    this.height = height;
    this.intersection?.disconnect();
    this.intersection = null;
    if (height <= 0) return;
    const marginPx = Math.max(200, Math.round(height * this.marginScreens));
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          this.listeners.get(entry.target as HTMLElement)?.(entry.isIntersecting);
        }
      },
      { root: this.viewport, rootMargin: `${marginPx}px 0px` },
    );
    for (const element of this.listeners.keys()) observer.observe(element);
    this.intersection = observer;
  }

  add(element: HTMLElement, listener: ProximityListener): () => void {
    this.listeners.set(element, listener);
    this.intersection?.observe(element);
    return () => {
      this.intersection?.unobserve(element);
      this.listeners.delete(element);
      if (this.listeners.size !== 0) return;
      this.resize.disconnect();
      this.intersection?.disconnect();
      this.intersection = null;
      const byMargin = viewportObservers.get(this.viewport);
      byMargin?.delete(this.marginScreens);
      if (byMargin && byMargin.size === 0) viewportObservers.delete(this.viewport);
    };
  }
}

const viewportObservers = new WeakMap<HTMLElement, Map<number, TranscriptMediaProximityObserver>>();

export function observeTranscriptMediaProximity(
  element: HTMLElement,
  marginScreens: number,
  listener: ProximityListener,
): () => void {
  const viewport = element.closest<HTMLElement>(".thread-scroll");
  if (!viewport || typeof IntersectionObserver === "undefined") {
    listener(true);
    return () => {};
  }
  let byMargin = viewportObservers.get(viewport);
  if (!byMargin) {
    byMargin = new Map();
    viewportObservers.set(viewport, byMargin);
  }
  let observer = byMargin.get(marginScreens);
  if (!observer) {
    observer = new TranscriptMediaProximityObserver(viewport, marginScreens);
    byMargin.set(marginScreens, observer);
  }
  return observer.add(element, listener);
}

/**
 * Track whether a media element sits within `marginScreens` of the transcript
 * scrollport. Elements rendered outside `.thread-scroll` (modals, standalone
 * fixtures) stay active immediately.
 */
export function useTranscriptMediaProximity<T extends HTMLElement>(
  marginScreens: number = MEDIA_PROXIMITY_VIDEO_SCREENS,
): { ref: RefObject<T | null>; near: boolean } {
  const ref = useRef<T | null>(null);
  const [near, setNear] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    return observeTranscriptMediaProximity(element, marginScreens, setNear);
  }, [marginScreens]);
  return { ref, near };
}

/** Single-active-player coordinator: starting one clip pauses any previous one. */
let activeMediaElement: HTMLMediaElement | null = null;

export function claimActiveTranscriptMedia(element: HTMLMediaElement): void {
  if (activeMediaElement && activeMediaElement !== element && !activeMediaElement.paused) {
    try {
      activeMediaElement.pause();
    } catch {
      // Ignore pause errors on detached media elements.
    }
  }
  activeMediaElement = element;
}

export function releaseActiveTranscriptMedia(element: HTMLMediaElement | null): void {
  if (element && activeMediaElement === element) {
    activeMediaElement = null;
  }
}

export type CachedVideoMeta = {
  aspectRatio?: number;
  poster?: string;
};

const VIDEO_META_CACHE_LIMIT = 40;
const VIDEO_POSTER_MAX_EDGE = 480;
const MEDIA_PLAYBACK_TIME_CACHE_LIMIT = 80;
const videoMetaCache = new Map<string, CachedVideoMeta>();
const mediaPlaybackTimeCache = new Map<string, number>();

function touchVideoMeta(url: string, patch: CachedVideoMeta): CachedVideoMeta {
  const existing = videoMetaCache.get(url);
  const next: CachedVideoMeta = { ...existing, ...patch };
  if (existing !== undefined) videoMetaCache.delete(url);
  videoMetaCache.set(url, next);
  while (videoMetaCache.size > VIDEO_META_CACHE_LIMIT) {
    const oldest = videoMetaCache.keys().next().value;
    if (oldest === undefined) break;
    videoMetaCache.delete(oldest);
  }
  return next;
}

export function getCachedVideoMeta(url: string | undefined): CachedVideoMeta | undefined {
  return url ? videoMetaCache.get(url) : undefined;
}

export function rememberMediaPlaybackTime(
  url: string | undefined,
  currentTime: number,
  duration?: number,
): void {
  if (!url || !Number.isFinite(currentTime)) return;
  if (currentTime <= 0.25) {
    mediaPlaybackTimeCache.delete(url);
    return;
  }
  if (typeof duration === "number" && Number.isFinite(duration) && duration > 0 && currentTime >= duration - 0.5) {
    mediaPlaybackTimeCache.delete(url);
    return;
  }
  if (mediaPlaybackTimeCache.has(url)) mediaPlaybackTimeCache.delete(url);
  mediaPlaybackTimeCache.set(url, currentTime);
  while (mediaPlaybackTimeCache.size > MEDIA_PLAYBACK_TIME_CACHE_LIMIT) {
    const oldest = mediaPlaybackTimeCache.keys().next().value;
    if (oldest === undefined) break;
    mediaPlaybackTimeCache.delete(oldest);
  }
}

export function getCachedMediaPlaybackTime(url: string | undefined): number | undefined {
  return url ? mediaPlaybackTimeCache.get(url) : undefined;
}

export function clearMediaPlaybackTime(url: string | undefined): void {
  if (url) mediaPlaybackTimeCache.delete(url);
}

export function restoreMediaPlaybackTime(
  media: HTMLMediaElement,
  url: string | undefined,
): void {
  const saved = getCachedMediaPlaybackTime(url);
  if (saved === undefined || saved <= 0.25) return;
  const duration = media.duration;
  if (Number.isFinite(duration) && duration > 0 && saved >= duration - 0.5) {
    clearMediaPlaybackTime(url);
    return;
  }
  try {
    if (Math.abs(media.currentTime - saved) > 0.25) {
      media.currentTime = saved;
    }
  } catch {
    // Ignore seek failures if media is not yet seekable.
  }
}

export function rememberVideoAspectRatio(
  url: string | undefined,
  videoWidth: number,
  videoHeight: number,
): number | undefined {
  if (!url || !Number.isFinite(videoWidth) || !Number.isFinite(videoHeight) || videoWidth <= 0 || videoHeight <= 0) {
    return undefined;
  }
  const ratio = videoWidth / videoHeight;
  if (!Number.isFinite(ratio) || ratio < 0.1 || ratio > 10) return undefined;
  touchVideoMeta(url, { aspectRatio: ratio });
  return ratio;
}

export function captureVideoPoster(
  video: HTMLVideoElement,
  url: string | undefined,
  force = false,
): string | undefined {
  if (!url || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return undefined;
  }
  const existing = videoMetaCache.get(url);
  if (existing?.poster && !force) return existing.poster;
  if (typeof document === "undefined") return undefined;
  try {
    const maxDim = Math.max(video.videoWidth, video.videoHeight);
    const scale = maxDim > VIDEO_POSTER_MAX_EDGE ? VIDEO_POSTER_MAX_EDGE / maxDim : 1;
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(video, 0, 0, width, height);
    const poster = canvas.toDataURL("image/jpeg", 0.72);
    if (!poster || !poster.startsWith("data:image/")) return undefined;
    touchVideoMeta(url, {
      aspectRatio: video.videoWidth / video.videoHeight,
      poster,
    });
    return poster;
  } catch {
    return undefined;
  }
}

export function resetTranscriptMediaCachesForTest(): void {
  activeMediaElement = null;
  videoMetaCache.clear();
  mediaPlaybackTimeCache.clear();
}
