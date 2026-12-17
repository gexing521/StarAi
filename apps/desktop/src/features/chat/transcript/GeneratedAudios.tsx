import { useTranslation } from "react-i18next";
import type { UiMessage } from "@pi-desktop/shared";
import { toolResultPayload } from "../../../lib/tool-presentation";
import { useAppStore } from "../../../stores/app-store";
import { Button, TooltipButton } from "../../../components/ui";
import { IconAudio, IconDownload, IconExternal, IconFolder, IconVideo } from "../../../components/icons";
import { useOpenChatFileRef, useRevealChatFileRef } from "../../../hooks/use-preview-target";
import { useChatNativeFilesAllowed, useChatSessionCapability } from "../../../hooks/use-chat-session-capability";
import { formatGeneratedAudioBytes, parseGeneratedAudioPayload } from "./generated-audio";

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
        const sizeText = formatGeneratedAudioBytes(file.bytes);
        const isVideo = file.mediaKind === "video";
        const labelParts = [
          isPreview ? t("audioPreview", { ns: "starAi" }) : parsed.model,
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
        const key = file.path ?? file.trustedUrl ?? `${index}:${file.downloadName}`;

        return (
          <figure key={key} className="generated-audio-card">
            {file.trustedUrl ? (
              isVideo ? (
                <video
                  className="generated-video-player"
                  src={file.trustedUrl}
                  controls
                  playsInline
                  preload="none"
                  aria-label={mediaAriaLabel}
                />
              ) : (
                <div className="generated-audio-player-wrap">
                  <audio
                    className="generated-audio-player"
                    src={file.trustedUrl}
                    controls
                    preload="none"
                    aria-label={mediaAriaLabel}
                  />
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
      })}
    </div>
  );
}
