import { useTranslation } from "react-i18next";
import { TooltipButton } from "../../../components/ui";
import { useReferencedImageDataUrl } from "../../../lib/use-referenced-image-data-url";
import {
  MEDIA_PROXIMITY_IMAGE_SCREENS,
  useTranscriptMediaProximity,
} from "../../../lib/transcript-media-lifecycle";
import { ContextMenu } from "../../../components/ContextMenu";
import { useChatFileMenu } from "../../../hooks/use-chat-file-menu";

const THUMBNAIL_MAX_EDGE = 160;

export type GeneratedImageRef = { path: string; mimeType?: string; index: number };

export function GeneratedImageThumbnail({ image, selected, onSelect, className, inDialog }: {
  image: GeneratedImageRef;
  selected: boolean;
  onSelect: () => void;
  className: string;
  inDialog?: boolean;
}) {
  const { t } = useTranslation();
  const { ref: buttonRef, near } = useTranscriptMediaProximity<HTMLButtonElement>(MEDIA_PROXIMITY_IMAGE_SCREENS);
  const active = Boolean(inDialog) || near;
  // In-dialog thumbnails feed GeneratedImageViewer's natural-dimension preload,
  // while inline transcript thumbnails only render at 44-52px.
  const src = useReferencedImageDataUrl(
    image.path,
    image.mimeType,
    undefined,
    inDialog ? { maxEdge: undefined, enabled: true } : { maxEdge: THUMBNAIL_MAX_EDGE, enabled: active },
  );
  const { fileMenu, openFileMenu, closeFileMenu } = useChatFileMenu();
  return (
    <>
      <TooltipButton
        ref={buttonRef}
        type="button"
        className={className}
        tooltip={t("settings.generatedImage", { index: image.index + 1 })}
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
        onContextMenu={src && !inDialog ? event => openFileMenu(event, {
          path: image.path, ...(src.startsWith("data:") ? { quoteImage: { dataUrl: src, mimeType: image.mimeType } } : {}),
        }) : undefined}
      >
        {active && src ? (
          <img src={src} alt="" decoding="async" />
        ) : (
          <span aria-hidden="true">{image.index + 1}</span>
        )}
      </TooltipButton>
      <ContextMenu state={fileMenu} onClose={closeFileMenu} />
    </>
  );
}
