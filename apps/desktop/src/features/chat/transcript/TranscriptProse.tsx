import { memo, useCallback, useContext, useMemo } from "react";
import { Markdown } from "../../../components/Markdown";
import { useTranscriptContentWindow } from "../../../hooks/use-transcript-content-window";
import { hasStatefulTranscriptContent } from "../../../lib/transcript-content-window";
import {
  MEDIA_PROXIMITY_IMAGE_SCREENS,
  useTranscriptMediaProximity,
} from "../../../lib/transcript-media-lifecycle";
import { TranscriptSearchContext } from "../../../lib/transcript-search-context";
import { ImagePreviewOptionsContext } from "../../../lib/use-referenced-image-data-url";
import { ScopeContext } from "./disclosure-scope";

const TRANSCRIPT_MARKDOWN_IMAGE_MAX_EDGE = 1120;

/** Preserve a measured, readable shell while releasing rich Markdown nodes. */
export const TranscriptProse = memo(function TranscriptProse({ source, streaming, messageId }: {
  source: string;
  streaming: boolean;
  messageId?: string;
}) {
  const { visible } = useContext(ScopeContext);
  const target = useContext(TranscriptSearchContext);
  const recyclable = useMemo(() => !streaming && !hasStatefulTranscriptContent(source), [source, streaming]);
  const { ref: windowRef, snapshot } = useTranscriptContentWindow<HTMLDivElement>(source,
    visible && recyclable && !(target && target.messageId === messageId));
  const { ref: mediaRef, near } = useTranscriptMediaProximity<HTMLDivElement>(MEDIA_PROXIMITY_IMAGE_SCREENS);
  const setRef = useCallback((node: HTMLDivElement | null) => {
    windowRef.current = node;
    mediaRef.current = node;
  }, [mediaRef, windowRef]);
  const imageOptions = useMemo(
    () => ({ maxEdge: TRANSCRIPT_MARKDOWN_IMAGE_MAX_EDGE, enabled: near }),
    [near],
  );
  return <div
    ref={setRef}
    className="prose-chat"
    data-transcript-content={visible && !snapshot ? "mounted" : "placeholder"}
    style={snapshot ? { height: snapshot.height, overflow: "clip", whiteSpace: "pre-wrap", overflowWrap: "anywhere" } : undefined}
  >
    {visible ? (
      <ImagePreviewOptionsContext.Provider value={imageOptions}>
        <Markdown
          source={source}
          streaming={streaming}
          previewText={snapshot?.text}
          recyclableBlocks={!streaming && !(target && target.messageId === messageId)}
        />
      </ImagePreviewOptionsContext.Provider>
    ) : null}
  </div>;
});
