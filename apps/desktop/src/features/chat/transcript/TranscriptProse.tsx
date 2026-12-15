import { memo, useContext, useMemo } from "react";
import { Markdown } from "../../../components/Markdown";
import { useTranscriptContentWindow } from "../../../hooks/use-transcript-content-window";
import { hasStatefulTranscriptContent } from "../../../lib/transcript-content-window";
import { TranscriptSearchContext } from "../../../lib/transcript-search-context";
import { ScopeContext } from "./disclosure-scope";

/** Preserve a measured, readable shell while releasing rich Markdown nodes. */
export const TranscriptProse = memo(function TranscriptProse({ source, streaming, messageId }: {
  source: string;
  streaming: boolean;
  messageId?: string;
}) {
  const { visible } = useContext(ScopeContext);
  const target = useContext(TranscriptSearchContext);
  const recyclable = useMemo(() => !streaming && !hasStatefulTranscriptContent(source), [source, streaming]);
  const { ref, snapshot } = useTranscriptContentWindow<HTMLDivElement>(source,
    visible && recyclable && !(target && target.messageId === messageId));
  return <div
    ref={ref}
    className="prose-chat"
    data-transcript-content={visible && !snapshot ? "mounted" : "placeholder"}
    style={snapshot ? { height: snapshot.height, overflow: "clip", whiteSpace: "pre-wrap", overflowWrap: "anywhere" } : undefined}
  >
    {visible ? <Markdown source={source} streaming={streaming} previewText={snapshot?.text} /> : null}
  </div>;
});
