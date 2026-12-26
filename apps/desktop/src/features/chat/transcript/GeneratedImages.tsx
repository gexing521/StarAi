import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { useTranslation } from "react-i18next";
import type { UiMessage } from "@pi-desktop/shared";
import {
  getCachedReferencedImageAspectRatio,
  rememberReferencedImageSize,
  useReferencedImagePreviewState,
} from "../../../lib/use-referenced-image-data-url";
import {
  MEDIA_PROXIMITY_IMAGE_SCREENS,
  useTranscriptMediaProximity,
} from "../../../lib/transcript-media-lifecycle";
import { api } from "../../../lib/api";
import { useSlotSessionId } from "../../../plugins/renderer-slots/use-slots";
import { toolResultPayload } from "../../../lib/tool-presentation";
import { useAppStore } from "../../../stores/app-store";
import { Button, TooltipButton } from "../../../components/ui";
import { IconDownload } from "../../../components/icons";
import { ContextMenu } from "../../../components/ContextMenu";
import { useChatFileMenu } from "../../../hooks/use-chat-file-menu";
import { useDownloadChatFileRef } from "../../../hooks/use-preview-target";
import { GeneratedImageViewer } from "./GeneratedImageViewer";
import { GeneratedImageThumbnail, type GeneratedImageRef } from "./GeneratedImageThumbnail";
import { generatedImageDownloadName } from "./generated-image-download";

const GENERATED_IMAGE_PREVIEW_MAX_EDGE = 960;

function triggerDownload(href: string, filename: string): void {
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function ImageResult({
  path,
  index,
  mimeType,
  onOpen,
}: {
  path: string;
  index: number;
  mimeType?: string;
  onOpen: (trigger: HTMLButtonElement) => void;
}) {
  const { t } = useTranslation();
  const paneSessionId = useSlotSessionId();
  const sessionId = useAppStore((s) => paneSessionId || s.activeSessionId);
  const { ref: cardRef, near } = useTranscriptMediaProximity<HTMLElement>(MEDIA_PROXIMITY_IMAGE_SCREENS);
  const { dataUrl, status, sourceMime } = useReferencedImagePreviewState(path, mimeType, undefined, {
    maxEdge: GENERATED_IMAGE_PREVIEW_MAX_EDGE,
    enabled: near,
  });
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const downloadingRef = useRef(false);
  const [aspectRatio, setAspectRatio] = useState<number | undefined>(() =>
    getCachedReferencedImageAspectRatio(path),
  );
  useEffect(() => {
    setAspectRatio(getCachedReferencedImageAspectRatio(path));
  }, [path, dataUrl]);
  const originalMime = mimeType ?? sourceMime;
  const downloadName =
    (originalMime ? generatedImageDownloadName(`data:${originalMime};base64,`, index) : null) ??
    generatedImageDownloadName(dataUrl, index);
  const { fileMenu, openFileMenu, closeFileMenu } = useChatFileMenu();
  const downloadFile = useDownloadChatFileRef();
  const streamed = dataUrl?.startsWith("pi-media://preview/");
  const cardStyle = aspectRatio
    ? ({ "--image-aspect-ratio": String(aspectRatio) } as CSSProperties)
    : undefined;

  const handleDownload = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    if (!dataUrl || !downloadName) return;
    event.preventDefault();
    if (streamed) {
      downloadFile(path, undefined, originalMime);
      return;
    }
    if (downloadingRef.current) return;
    downloadingRef.current = true;
    void api
      .fsReadImageDataUrl(path, originalMime, sessionId)
      .then((result) => {
        const original = result.kind === "image" && result.dataUrl ? result.dataUrl : dataUrl;
        const filename = generatedImageDownloadName(original, index) ?? downloadName;
        triggerDownload(original, filename);
      })
      .catch(() => {
        triggerDownload(dataUrl, downloadName);
      })
      .finally(() => {
        downloadingRef.current = false;
      });
  };

  const showPlaceholder = !near || status === "idle" || status === "loading";
  const imageReady = Boolean(dataUrl) && failedSrc !== dataUrl;

  return (
    <figure ref={cardRef} className="generated-image-card" style={cardStyle}>
      <TooltipButton
        type="button"
        className="generated-image-preview"
        onClick={(event) => onOpen(event.currentTarget)}
        onContextMenu={dataUrl && imageReady ? event => openFileMenu(event, {
          path,
          ...(!streamed ? { quoteImage: { dataUrl, name: downloadName ?? undefined, mimeType: originalMime } } : {}),
        }) : undefined}
        tooltip={t("settings.generatedImage", { index: index + 1 })}
      >
        {showPlaceholder ? (
          <span className="generated-image-placeholder" aria-hidden="true" />
        ) : imageReady && dataUrl ? (
          <img
            src={dataUrl}
            alt={t("settings.generatedImage", { index: index + 1 })}
            decoding="async"
            onLoad={(event) => {
              const ratio = rememberReferencedImageSize(
                path,
                event.currentTarget.naturalWidth,
                event.currentTarget.naturalHeight,
              );
              if (ratio) setAspectRatio(ratio);
            }}
            onError={() => setFailedSrc(dataUrl)}
          />
        ) : (
          <span>{t("settings.imagePreviewUnavailable")}</span>
        )}
      </TooltipButton>
      <ContextMenu state={fileMenu} onClose={closeFileMenu} />
      <figcaption className="generated-image-actions">
        {downloadName && dataUrl && imageReady ? (
          <a
            href={dataUrl}
            download={downloadName}
            onClick={handleDownload}
            aria-label={t("settings.downloadGeneratedImage")}
            title={t("settings.downloadGeneratedImage")}
          >
            <IconDownload size={18} />
          </a>
        ) : null}
      </figcaption>
    </figure>
  );
}

export function GeneratedImages({ message }: { message: UiMessage }) {
  const { t } = useTranslation();
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [selectedImageIndex, setSelectedImageIndex] = useState(0);
  const focusReturnRef = useRef<HTMLElement | null>(null);
  if (message.toolName !== "GenerateImages") return null;
  const payload = toolResultPayload(message);
  const record =
    payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  const results =
    record?.kind === "generated-images" && Array.isArray(record.results) ? record.results : [];
  const images: GeneratedImageRef[] = results.flatMap((raw, index) => {
    if (!raw || typeof raw !== "object") return [];
    const item = raw as Record<string, unknown>;
    return item.status === "succeeded" && typeof item.path === "string"
      ? [{ path: item.path, index, mimeType: typeof item.mimeType === "string" ? item.mimeType : undefined }]
      : [];
  });
  const selectedPosition = Math.min(selectedImageIndex, Math.max(0, images.length - 1));
  const selectedImage = images[selectedPosition];
  const needsSetup =
    record?.kind === "image-generation-error" &&
    [
      "IMAGE_NOT_CONFIGURED",
      "IMAGE_MODEL_UNAVAILABLE",
      "IMAGE_AUTH_FAILED",
      "IMAGE_AUTH_UNSUPPORTED",
    ].includes(String(record.errorCode));
  return (
    <div className="generated-images" aria-label={t("settings.imageModel")}>
      {needsSetup ? (
        <div>
          <p>{t("settings.imageModelSetupHint")}</p>
          <Button
            variant="ghost"
            onClick={() => {
              const state = useAppStore.getState();
              state.setSettingsTab("agent");
              state.setSettingsAnchor("settings.imageModel");
            }}
          >
            {t("settings.configureImageModel")}
          </Button>
        </div>
      ) : null}
      {selectedImage ? (
        <div className={`generated-image-set${images.length > 1 ? " is-multiple" : ""}`}>
          <ImageResult
            path={selectedImage.path}
            index={selectedImage.index}
            mimeType={selectedImage.mimeType}
            onOpen={(trigger) => {
              focusReturnRef.current = trigger;
              setViewerIndex(selectedPosition);
            }}
          />
          {images.length > 1 ? (
            <nav className="generated-image-thumbnails" aria-label={t("chat.imagePreview.title")}>
              {images.map((image, position) => (
                <GeneratedImageThumbnail
                  key={`${image.index}:${image.path}`}
                  image={image}
                  selected={position === selectedPosition}
                  onSelect={() => setSelectedImageIndex(position)}
                  className="generated-image-thumb"
                />
              ))}
            </nav>
          ) : null}
        </div>
      ) : null}
      {results.map((raw, index) => {
        if (!raw || typeof raw !== "object") return null;
        const item = raw as Record<string, unknown>;
        return item.status === "succeeded" && typeof item.path === "string" ? null : (
          <p key={index} role="status">
            {t("settings.imageGenerationFailed", { index: index + 1 })}{" "}
            {typeof item.errorCode === "string" ? item.errorCode : ""}
          </p>
        );
      })}
      {viewerIndex !== null && images[viewerIndex] ? (
        <GeneratedImageViewer
          images={images}
          selectedIndex={viewerIndex}
          onSelect={(index) => {
            setViewerIndex(index);
            setSelectedImageIndex(index);
          }}
          onClose={() => setViewerIndex(null)}
          focusReturnRef={focusReturnRef}
        />
      ) : null}
    </div>
  );
}
