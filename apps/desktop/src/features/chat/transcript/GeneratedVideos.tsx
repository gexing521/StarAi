import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { formatStarAiMediaPrice, type UiMessage } from "@pi-desktop/shared";
import { toolResultPayload } from "../../../lib/tool-presentation";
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
} from "../../../lib/transcript-media-lifecycle";
import { useRetainTranscriptTurn } from "../../../lib/turn-retention-context";
import { useAppStore } from "../../../stores/app-store";
import { Button } from "../../../components/ui";
import { IconDownload } from "../../../components/icons";

function videoDownloadName(path?: string): string {
  if (!path) return "generated-video.mp4";
  const base = path.split(/[\\/]/).pop()?.trim();
  return base && /\.[a-z0-9]{2,5}$/i.test(base) ? base : "generated-video.mp4";
}

function GeneratedVideoPlayer({
  mediaUrl,
  label,
}: {
  mediaUrl: string;
  label: string;
}) {
  const { ref: stageRef, near } = useTranscriptMediaProximity<HTMLDivElement>(MEDIA_PROXIMITY_VIDEO_SCREENS);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [focused, setFocused] = useState(false);
  const cached = getCachedVideoMeta(mediaUrl);
  const [aspectRatio, setAspectRatio] = useState<number | undefined>(cached?.aspectRatio);
  const [poster, setPoster] = useState<string | undefined>(cached?.poster);
  const active = near || playing || focused;
  useRetainTranscriptTurn(playing);

  useEffect(() => {
    const next = getCachedVideoMeta(mediaUrl);
    setAspectRatio(next?.aspectRatio);
    setPoster(next?.poster);
  }, [mediaUrl]);

  useEffect(() => {
    const video = videoRef.current;
    return () => {
      releaseActiveTranscriptMedia(video);
    };
  }, [active]);

  const stageStyle = aspectRatio
    ? ({ "--video-aspect-ratio": String(aspectRatio) } as CSSProperties)
    : undefined;

  return (
    <div
      ref={stageRef}
      className="generated-video-stage"
      style={stageStyle}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
    >
      {active ? (
        <video
          ref={videoRef}
          className="generated-video-player"
          src={mediaUrl}
          poster={poster}
          controls
          playsInline
          preload="metadata"
          aria-label={label}
          onLoadedMetadata={(event) => {
            const ratio = rememberVideoAspectRatio(
              mediaUrl,
              event.currentTarget.videoWidth,
              event.currentTarget.videoHeight,
            );
            if (ratio) setAspectRatio(ratio);
            restoreMediaPlaybackTime(event.currentTarget, mediaUrl);
          }}
          onLoadedData={(event) => {
            const captured = captureVideoPoster(event.currentTarget, mediaUrl);
            if (captured) setPoster(captured);
          }}
          onTimeUpdate={(event) => {
            rememberMediaPlaybackTime(mediaUrl, event.currentTarget.currentTime, event.currentTarget.duration);
          }}
          onSeeked={(event) => {
            rememberMediaPlaybackTime(mediaUrl, event.currentTarget.currentTime, event.currentTarget.duration);
            if (event.currentTarget.currentTime > 0) {
              const captured = captureVideoPoster(event.currentTarget, mediaUrl, true);
              if (captured) setPoster(captured);
            }
          }}
          onPlay={(event) => {
            claimActiveTranscriptMedia(event.currentTarget);
            setPlaying(true);
          }}
          onPause={(event) => {
            rememberMediaPlaybackTime(mediaUrl, event.currentTarget.currentTime, event.currentTarget.duration);
            if (event.currentTarget.currentTime > 0) {
              const captured = captureVideoPoster(event.currentTarget, mediaUrl, true);
              if (captured) setPoster(captured);
            }
            releaseActiveTranscriptMedia(event.currentTarget);
            setPlaying(false);
          }}
          onEnded={(event) => {
            clearMediaPlaybackTime(mediaUrl);
            releaseActiveTranscriptMedia(event.currentTarget);
            setPlaying(false);
          }}
        />
      ) : (
        <div className="generated-video-placeholder" aria-hidden="true">
          {poster ? <img src={poster} alt="" decoding="async" /> : null}
        </div>
      )}
    </div>
  );
}

export function GeneratedVideos({ message }: { message: UiMessage }) {
  const { t } = useTranslation();
  if (message.toolName !== "GenerateVideo") return null;
  const payload = toolResultPayload(message);
  const record =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  if (!record) return null;

  if (record.kind === "video-generation-error") {
    const errorCode = typeof record.errorCode === "string" ? record.errorCode : "";
    const detail = typeof record.message === "string" ? record.message : "";
    const needsLogin = errorCode === "STARAI_LOGIN_REQUIRED";
    return (
      <div className="generated-videos" aria-label={t("videoModel", { ns: "starAi" })}>
        <div className="generated-video-notice" role="status">
          <p>{needsLogin ? t("videoSignInHint", { ns: "starAi" }) : detail || t("videoGenerationFailed", { ns: "starAi" })}</p>
          {needsLogin ? (
            <Button
              variant="ghost"
              onClick={() => {
                useAppStore.getState().setSettingsTab("agent");
              }}
            >
              {t("openSettings", { ns: "starAi" })}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  if (record.kind !== "generated-video") return null;
  const result =
    record.result && typeof record.result === "object"
      ? (record.result as Record<string, unknown>)
      : null;
  if (!result || result.status !== "succeeded") {
    const detail = typeof result?.error === "string" ? result.error : "";
    return (
      <div className="generated-videos" aria-label={t("videoModel", { ns: "starAi" })}>
        <p role="status">
          {t("videoGenerationFailed", { ns: "starAi" })}
          {detail ? `: ${detail}` : ""}
        </p>
      </div>
    );
  }

  const mediaUrl = typeof result.mediaUrl === "string" ? result.mediaUrl : undefined;
  const filePath = typeof result.path === "string" ? result.path : undefined;
  const model =
    typeof result.model === "string"
      ? result.model
      : typeof record.modelId === "string"
        ? record.modelId
        : undefined;
  const billed = typeof result.billedAmount === "number" && Number.isFinite(result.billedAmount)
    ? formatStarAiMediaPrice(result.billedAmount)
    : undefined;
  const downloadName = videoDownloadName(filePath);

  return (
    <div className="generated-videos" aria-label={t("videoModel", { ns: "starAi" })}>
      <figure className="generated-video-card">
        {mediaUrl ? (
          <GeneratedVideoPlayer
            mediaUrl={mediaUrl}
            label={t("generatedVideo", { ns: "starAi" })}
          />
        ) : null}
        <figcaption className="generated-video-meta">
          <span className="generated-video-label" title={filePath ?? downloadName}>
            {[model, downloadName, billed].filter(Boolean).join(" · ")}
          </span>
          {mediaUrl ? (
            <a
              className="generated-video-download"
              href={mediaUrl}
              download={downloadName}
              aria-label={t("downloadGeneratedVideo", { ns: "starAi" })}
              title={t("downloadGeneratedVideo", { ns: "starAi" })}
            >
              <IconDownload size={16} />
            </a>
          ) : null}
        </figcaption>
      </figure>
    </div>
  );
}
