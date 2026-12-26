import { createContext, useContext, useEffect, useRef, useState, type ComponentProps, type CSSProperties } from "react";
import {
  captureVideoPoster,
  claimActiveTranscriptMedia,
  clearMediaPlaybackTime,
  getCachedVideoMeta,
  MEDIA_PROXIMITY_VIDEO_SCREENS,
  releaseActiveTranscriptMedia,
  rememberMediaPlaybackTime,
  rememberVideoAspectRatio,
  restoreMediaPlaybackTime,
  useTranscriptMediaProximity,
} from "../lib/transcript-media-lifecycle";
import { useRetainTranscriptTurn } from "../lib/turn-retention-context";

// File previews must never load network resources just by opening a document.
export const OfflineMarkdown = createContext(false);

export function AudioBlock({ node: _node, src, onLoadedMetadata, onTimeUpdate, onSeeked, onPlay, onPause, onEnded, ...rest }: ComponentProps<"audio"> & { node?: unknown }) {
  const offline = useContext(OfflineMarkdown);
  const mediaSrc = typeof src === "string" ? src : "";
  const { ref: wrapRef, near } = useTranscriptMediaProximity<HTMLSpanElement>(MEDIA_PROXIMITY_VIDEO_SCREENS);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [focused, setFocused] = useState(false);
  const active = near || playing || focused;
  useRetainTranscriptTurn(playing);
  useEffect(() => {
    const audio = audioRef.current;
    return () => releaseActiveTranscriptMedia(audio);
  }, [active]);
  if (offline) return null;
  return (
    <span
      ref={wrapRef}
      className="chat-audio"
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      {active ? (
        <audio
          ref={audioRef}
          controls
          preload="none"
          src={mediaSrc}
          onLoadedMetadata={(event) => {
            restoreMediaPlaybackTime(event.currentTarget, mediaSrc || undefined);
            onLoadedMetadata?.(event);
          }}
          onTimeUpdate={(event) => {
            rememberMediaPlaybackTime(mediaSrc || undefined, event.currentTarget.currentTime, event.currentTarget.duration);
            onTimeUpdate?.(event);
          }}
          onSeeked={(event) => {
            rememberMediaPlaybackTime(mediaSrc || undefined, event.currentTarget.currentTime, event.currentTarget.duration);
            onSeeked?.(event);
          }}
          onPlay={(event) => {
            claimActiveTranscriptMedia(event.currentTarget);
            setPlaying(true);
            onPlay?.(event);
          }}
          onPause={(event) => {
            rememberMediaPlaybackTime(mediaSrc || undefined, event.currentTarget.currentTime, event.currentTarget.duration);
            releaseActiveTranscriptMedia(event.currentTarget);
            setPlaying(false);
            onPause?.(event);
          }}
          onEnded={(event) => {
            clearMediaPlaybackTime(mediaSrc || undefined);
            releaseActiveTranscriptMedia(event.currentTarget);
            setPlaying(false);
            onEnded?.(event);
          }}
          {...rest}
        />
      ) : (
        <span className="generated-audio-placeholder" aria-hidden="true" />
      )}
    </span>
  );
}

export function VideoBlock({ node: _node, src, onPlay, onPause, onEnded, onLoadedMetadata, onLoadedData, onTimeUpdate, onSeeked, ...rest }: ComponentProps<"video"> & { node?: unknown }) {
  const offline = useContext(OfflineMarkdown);
  const mediaSrc = typeof src === "string" ? src : "";
  const { ref: wrapRef, near } = useTranscriptMediaProximity<HTMLSpanElement>(MEDIA_PROXIMITY_VIDEO_SCREENS);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [focused, setFocused] = useState(false);
  const cached = getCachedVideoMeta(mediaSrc || undefined);
  const [aspectRatio, setAspectRatio] = useState<number | undefined>(cached?.aspectRatio);
  const [poster, setPoster] = useState<string | undefined>(cached?.poster);
  const active = near || playing || focused;
  useRetainTranscriptTurn(playing);
  useEffect(() => {
    const next = getCachedVideoMeta(mediaSrc || undefined);
    setAspectRatio(next?.aspectRatio);
    setPoster(next?.poster);
  }, [mediaSrc]);
  useEffect(() => {
    const video = videoRef.current;
    return () => releaseActiveTranscriptMedia(video);
  }, [active]);
  if (offline) return null;
  const stageStyle = aspectRatio
    ? ({ "--video-aspect-ratio": String(aspectRatio) } as CSSProperties)
    : undefined;
  return (
    <span
      ref={wrapRef}
      className="chat-video"
      style={stageStyle}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      {active ? (
        <video
          ref={videoRef}
          controls
          playsInline
          preload="none"
          poster={poster}
          src={mediaSrc}
          onLoadedMetadata={(event) => {
            const ratio = rememberVideoAspectRatio(
              mediaSrc || undefined,
              event.currentTarget.videoWidth,
              event.currentTarget.videoHeight,
            );
            if (ratio) setAspectRatio(ratio);
            restoreMediaPlaybackTime(event.currentTarget, mediaSrc || undefined);
            onLoadedMetadata?.(event);
          }}
          onLoadedData={(event) => {
            const captured = captureVideoPoster(event.currentTarget, mediaSrc || undefined);
            if (captured) setPoster(captured);
            onLoadedData?.(event);
          }}
          onTimeUpdate={(event) => {
            rememberMediaPlaybackTime(mediaSrc || undefined, event.currentTarget.currentTime, event.currentTarget.duration);
            onTimeUpdate?.(event);
          }}
          onSeeked={(event) => {
            rememberMediaPlaybackTime(mediaSrc || undefined, event.currentTarget.currentTime, event.currentTarget.duration);
            if (event.currentTarget.currentTime > 0) {
              const captured = captureVideoPoster(event.currentTarget, mediaSrc || undefined, true);
              if (captured) setPoster(captured);
            }
            onSeeked?.(event);
          }}
          onPlay={(event) => {
            claimActiveTranscriptMedia(event.currentTarget);
            setPlaying(true);
            onPlay?.(event);
          }}
          onPause={(event) => {
            rememberMediaPlaybackTime(mediaSrc || undefined, event.currentTarget.currentTime, event.currentTarget.duration);
            if (event.currentTarget.currentTime > 0) {
              const captured = captureVideoPoster(event.currentTarget, mediaSrc || undefined, true);
              if (captured) setPoster(captured);
            }
            releaseActiveTranscriptMedia(event.currentTarget);
            setPlaying(false);
            onPause?.(event);
          }}
          onEnded={(event) => {
            clearMediaPlaybackTime(mediaSrc || undefined);
            releaseActiveTranscriptMedia(event.currentTarget);
            setPlaying(false);
            onEnded?.(event);
          }}
          {...rest}
        />
      ) : (
        <span className="generated-video-placeholder" aria-hidden="true">
          {poster ? <img src={poster} alt="" decoding="async" /> : null}
        </span>
      )}
    </span>
  );
}
