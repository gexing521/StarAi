import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { UiMessage } from "@pi-desktop/shared";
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
import { Button, TooltipButton } from "../../../components/ui";
import { IconAudio, IconDownload, IconExternal, IconFolder, IconVideo } from "../../../components/icons";
import { useOpenChatFileRef, useRevealChatFileRef } from "../../../hooks/use-preview-target";
import { useChatNativeFilesAllowed, useChatSessionCapability } from "../../../hooks/use-chat-session-capability";
import {
  formatGeneratedAudioBytes,
  parseGeneratedAudioPayload,
  type GeneratedAudioFileItem,
} from "./generated-audio";

const GeneratedAudioCard = memo(function GeneratedAudioCard({
  file,
  isPreview,
  model,
  localToolsAllowed,
  nativeFilesAllowed,
  openFileRef,
  revealFileRef,
}: {
  file: GeneratedAudioFileItem;
  isPreview: boolean;
  model?: string;
  localToolsAllowed: boolean;
  nativeFilesAllowed: boolean;
  openFileRef: ReturnType<typeof useOpenChatFileRef>;
  revealFileRef: ReturnType<typeof useRevealChatFileRef>;
}) {
  const { t } = useTranslation();
  const { ref: cardRef, near } = useTranscriptMediaProximity<HTMLElement>(MEDIA_PROXIMITY_VIDEO_SCREENS);
  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [focused, setFocused] = useState(false);
  const isVideo = file.mediaKind === "video";
  const cached = isVideo ? getCachedVideoMeta(file.trustedUrl) : undefined;
  const [aspectRatio, setAspectRatio] = useState<number | undefined>(cached?.aspectRatio);
  const [poster, setPoster] = useState<string | undefined>(cached?.poster);
  const active = near || playing || focused;
  useRetainTranscriptTurn(playing);

  useEffect(() => {
    if (!isVideo) return;
    const next = getCachedVideoMeta(file.trustedUrl);
    setAspectRatio(next?.aspectRatio);
    setPoster(next?.poster);
  }, [file.trustedUrl, isVideo]);

  useEffect(() => {
    const media = mediaRef.current;
    return () => {
      releaseActiveTranscriptMedia(media);
    };
  }, [active]);

  const sizeText = formatGeneratedAudioBytes(file.bytes);
  const labelParts = [
    isPreview ? t("audioPreview", { ns: "starAi" }) : model,
    file.downloadName,
    sizeText,
  ].filter(Boolean);
  const mediaAriaLabel = isVideo
    ? t("generatedAudioVideo", { ns: "starAi" })
    : isPreview
      ? t("audioPreview", { ns: "starAi" })
      : t("generatedAudio", { ns: "starAi" });
  const downloadLabel = isVideo
    ? t("downloadGeneratedAudioVideo", { ns: "starAi" })
    : t("downloadGeneratedAudio", { ns: "starAi" });
  const stageStyle = aspectRatio
    ? ({ "--video-aspect-ratio": String(aspectRatio) } as CSSProperties)
    : undefined;

  return (
    <figure
      ref={cardRef}
      className="generated-audio-card"
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
    >
      {file.trustedUrl ? (
        isVideo ? (
          <div className="generated-video-stage" style={stageStyle}>
            {active ? (
              <video
                ref={(node) => { mediaRef.current = node; }}
                className="generated-video-player"
                src={file.trustedUrl}
                poster={poster}
                controls
                playsInline
                preload="none"
                aria-label={mediaAriaLabel}
                onLoadedMetadata={(event) => {
                  const ratio = rememberVideoAspectRatio(
                    file.trustedUrl,
                    event.currentTarget.videoWidth,
                    event.currentTarget.videoHeight,
                  );
                  if (ratio) setAspectRatio(ratio);
                  restoreMediaPlaybackTime(event.currentTarget, file.trustedUrl);
                }}
                onLoadedData={(event) => {
                  const captured = captureVideoPoster(event.currentTarget, file.trustedUrl);
                  if (captured) setPoster(captured);
                }}
                onTimeUpdate={(event) => {
                  rememberMediaPlaybackTime(file.trustedUrl, event.currentTarget.currentTime, event.currentTarget.duration);
                }}
                onSeeked={(event) => {
                  rememberMediaPlaybackTime(file.trustedUrl, event.currentTarget.currentTime, event.currentTarget.duration);
                  if (event.currentTarget.currentTime > 0) {
                    const captured = captureVideoPoster(event.currentTarget, file.trustedUrl, true);
                    if (captured) setPoster(captured);
                  }
                }}
                onPlay={(event) => {
                  claimActiveTranscriptMedia(event.currentTarget);
                  setPlaying(true);
                }}
                onPause={(event) => {
                  rememberMediaPlaybackTime(file.trustedUrl, event.currentTarget.currentTime, event.currentTarget.duration);
                  if (event.currentTarget.currentTime > 0) {
                    const captured = captureVideoPoster(event.currentTarget, file.trustedUrl, true);
                    if (captured) setPoster(captured);
                  }
                  releaseActiveTranscriptMedia(event.currentTarget);
                  setPlaying(false);
                }}
                onEnded={(event) => {
                  clearMediaPlaybackTime(file.trustedUrl);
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
        ) : (
          <div className="generated-audio-player-wrap">
            {active ? (
              <audio
                ref={(node) => { mediaRef.current = node; }}
                className="generated-audio-player"
                src={file.trustedUrl}
                controls
                preload="none"
                aria-label={mediaAriaLabel}
                onLoadedMetadata={(event) => {
                  restoreMediaPlaybackTime(event.currentTarget, file.trustedUrl);
                }}
                onTimeUpdate={(event) => {
                  rememberMediaPlaybackTime(file.trustedUrl, event.currentTarget.currentTime, event.currentTarget.duration);
                }}
                onSeeked={(event) => {
                  rememberMediaPlaybackTime(file.trustedUrl, event.currentTarget.currentTime, event.currentTarget.duration);
                }}
                onPlay={(event) => {
                  claimActiveTranscriptMedia(event.currentTarget);
                  setPlaying(true);
                }}
                onPause={(event) => {
                  rememberMediaPlaybackTime(file.trustedUrl, event.currentTarget.currentTime, event.currentTarget.duration);
                  releaseActiveTranscriptMedia(event.currentTarget);
                  setPlaying(false);
                }}
                onEnded={(event) => {
                  clearMediaPlaybackTime(file.trustedUrl);
                  releaseActiveTranscriptMedia(event.currentTarget);
                  setPlaying(false);
                }}
              />
            ) : (
              <div className="generated-audio-placeholder" aria-hidden="true" />
            )}
          </div>
        )
      ) : (
        <p className="generated-audio-unavailable" role="status">
          {t("audioPreviewUnavailable", { ns: "starAi" })}
        </p>
      )}
      <figcaption className="generated-audio-meta">
        <span className="generated-audio-title" title={file.path ?? file.downloadName}>
          <span className="generated-audio-icon" aria-hidden>
            {isVideo ? <IconVideo size={14} /> : <IconAudio size={14} />}
          </span>
          <span className="generated-audio-label">{labelParts.join(" · ")}</span>
        </span>
        <span className="generated-audio-actions">
          {localToolsAllowed && file.path ? (
            <TooltipButton
              type="button"
              className="generated-audio-action"
              tooltip={t("chat.openFile")}
              ariaLabel={t("chat.openFile")}
              onClick={() => openFileRef(file.path!, undefined, file.mimeType)}
            >
              <IconExternal size={15} />
            </TooltipButton>
          ) : null}
          {nativeFilesAllowed && file.path ? (
            <TooltipButton
              type="button"
              className="generated-audio-action"
              tooltip={t("chat.revealFileInFolder")}
              ariaLabel={t("chat.revealFileInFolder")}
              onClick={() => revealFileRef(file.path!)}
            >
              <IconFolder size={15} />
            </TooltipButton>
          ) : null}
          {file.trustedUrl ? (
            <a
              className="generated-audio-action"
              href={file.trustedUrl}
              download={file.downloadName}
              aria-label={downloadLabel}
              title={downloadLabel}
            >
              <IconDownload size={15} />
            </a>
          ) : null}
        </span>
      </figcaption>
    </figure>
  );
});

export function GeneratedAudios({ message }: { message: UiMessage }) {
  const { t } = useTranslation();
  const localToolsAllowed = useChatSessionCapability("canUseLocalTools");
  const nativeFilesAllowed = useChatNativeFilesAllowed();
  const openFileRef = useOpenChatFileRef();
  const revealFileRef = useRevealChatFileRef();

  if (message.toolName !== "GenerateAudio") return null;
  const parsed = parseGeneratedAudioPayload(toolResultPayload(message));
  if (!parsed) return null;

  if (parsed.kind === "audio-generation-error") {
    const needsLogin = parsed.errorCode === "STARAI_LOGIN_REQUIRED";
    return (
      <div className="generated-audios" aria-label={t("audioModel", { ns: "starAi" })}>
        <div className="generated-audio-notice" role="status">
          <p>
            {needsLogin
              ? t("audioSignInHint", { ns: "starAi" })
              : parsed.errorCode === "INVALID_ARGUMENT"
                ? t("audioInvalidArguments", { ns: "starAi" })
                : parsed.message || t("audioGenerationFailed", { ns: "starAi" })}
          </p>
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

  const isPreview = parsed.kind === "audio-preview";
  const regionLabel = isPreview
    ? t("audioPreview", { ns: "starAi" })
    : t("audioModel", { ns: "starAi" });

  return (
    <div className="generated-audios" aria-label={regionLabel}>
      {parsed.files.map((file, index) => {
        const key = file.path ?? file.trustedUrl ?? `${index}:${file.downloadName}`;
        return (
          <GeneratedAudioCard
            key={key}
            file={file}
            isPreview={isPreview}
            model={parsed.model}
            localToolsAllowed={localToolsAllowed}
            nativeFilesAllowed={nativeFilesAllowed}
            openFileRef={openFileRef}
            revealFileRef={revealFileRef}
          />
        );
      })}
    </div>
  );
}
