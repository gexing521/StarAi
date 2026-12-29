import { createContext, useContext, useEffect, useImperativeHandle, useRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/api";
import type { ProductionMediaVersion as Version } from "./oh-story/production-runtime";
import { isProjectPath } from "./workspace";

export const MediaSession = createContext("");
const preview = /^pi-media:\/\/preview\/[a-z0-9-]+$/iu;

async function resolveMedia(sessionId: string, path: string, kind: Version["kind"]) {
  if (!sessionId || !isProjectPath(path)) return null;
  if (kind === "image") {
    const result = await api.fsReadImagePreview(path, 960, undefined, sessionId);
    if (result.kind !== "image") return null;
    if (result.dataUrl && /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,/iu.test(result.dataUrl)) return result.dataUrl;
    return result.previewUrl && preview.test(result.previewUrl) ? result.previewUrl : null;
  }
  const result = await api.fsReadMediaUrl(path, undefined, sessionId, true);
  return result.kind === "media" && result.mediaKind === kind && preview.test(result.url) ? result.url : null;
}

/** Main owns streaming tokens. Drop off-screen sources and invalidate outstanding reads on unmount. */
function useMedia<T extends HTMLImageElement | HTMLMediaElement>({ kind, path }: Version) {
  const sessionId = useContext(MediaSession);
  const ref = useRef<T>(null);
  const key = JSON.stringify([sessionId, path, kind]);
  const [result, setResult] = useState<{ key: string; src: string | null }>();
  const src = result?.key === key ? result.src : undefined;
  useEffect(() => {
    const element = ref.current;
    if (!element || !path) return;
    let epoch = 0;
    let disposed = false;
    const clear = () => {
      epoch++;
      if (element instanceof HTMLMediaElement) {
        element.pause();
        element.removeAttribute("src");
        element.load();
      }
    };
    const observer = new IntersectionObserver(([entry]) => {
      if (disposed) return;
      if (!entry?.isIntersecting) {
        clear();
        setResult(undefined);
        return;
      }
      const request = ++epoch;
      void resolveMedia(sessionId, path, kind).then(value => {
        if (epoch === request) setResult({ key, src: value });
      }, () => { if (epoch === request) setResult({ key, src: null }); });
    }, { rootMargin: "240px" });
    observer.observe(element);
    return () => { disposed = true; observer.disconnect(); clear(); };
  }, [key, kind, path, sessionId]);
  const { t } = useTranslation();
  return { ref, src: src ?? undefined, onError: () => setResult({ key, src: null }),
    title: src === null ? t("drama.previewFailed") : path, "data-preview-error": src === null || undefined };
}

export function ProjectImage({ version, ...props }: { version: Version } & Omit<ComponentProps<"img">, "src" | "srcSet">) {
  return <img {...props} {...useMedia<HTMLImageElement>(version)} />;
}

export function ProjectVideo({ version, ref, ...props }: { version: Version } & Omit<ComponentProps<"video">, "src">) {
  const media = useMedia<HTMLVideoElement>(version);
  useImperativeHandle(ref, () => media.ref.current!, [media.ref]);
  return <video {...props} {...media} />;
}

function Audio({ version }: { version: Version }) {
  return <audio className="oh-story-media-preview" controls preload="metadata" {...useMedia<HTMLAudioElement>(version)} />;
}

export function MediaPreview({ version, interactive = true }: { version: Version; interactive?: boolean }) {
  const className = "oh-story-media-preview";
  if (version.kind === "image") return <ProjectImage className={className} version={version} alt={version.targetId} loading="lazy" />;
  if (version.kind === "audio") return interactive ? <Audio version={version} /> : <span aria-hidden>♫</span>;
  return <ProjectVideo className={className} version={version} playsInline controls={interactive} muted={!interactive} preload="metadata" />;
}
