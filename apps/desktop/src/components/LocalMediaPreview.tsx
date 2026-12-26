import { Children, isValidElement, useContext, useEffect, useState, type ReactNode } from "react";
import type { ExtraProps } from "react-markdown";
import { resolvePreviewMediaMime, type FsReadMediaUrlResult } from "@pi-desktop/shared";
import { useChatNativeFilesAllowed } from "../hooks/use-chat-session-capability";
import { useOpenChatFileRef } from "../hooks/use-preview-target";
import { api } from "../lib/api";
import { markdownLinkFileTarget } from "../lib/chat-links";
import { useTranscriptMediaProximity } from "../lib/transcript-media-lifecycle";
import { useSlotSessionId } from "../plugins/renderer-slots/use-slots";
import { useAppStore } from "../stores/app-store";
import { AudioBlock, OfflineMarkdown, VideoBlock } from "./MarkdownMedia";
import { Button } from "./ui";

type Media = Extract<FsReadMediaUrlResult, { kind: "media" }>;
type LocalMediaProps = {
  path: string;
  name?: string;
  mimeType?: string;
  /** The existing file action remains available even for unplayable codecs. */
  fallback?: ReactNode;
};

/** Sanitized HTML media uses the same containment checks as explicit Markdown links. */
export function MarkdownMediaTag({ node, src, children, preload, className, poster }: ExtraProps & {
  src?: string; children?: ReactNode; preload?: string; className?: string; poster?: string;
}) {
  const offline = useContext(OfflineMarkdown);
  const open = useOpenChatFileRef();
  const allowed = useChatNativeFilesAllowed();
  const nested = Children.toArray(children).find(child => isValidElement(child) && child.type === "source");
  const source = src || (isValidElement<{ src?: string }>(nested) ? nested.props.src : undefined);
  if (offline || typeof source !== "string" || !source) return null;
  if (/^https?:\/\//i.test(source)) {
    const props = { src: source, preload: preload ?? "none", className };
    return node?.tagName === "video"
      ? <VideoBlock {...props} poster={poster && /^https?:\/\//i.test(poster) ? poster : undefined} />
      : <AudioBlock {...props} />;
  }
  const file = allowed && markdownLinkFileTarget(source, null, null);
  if (!file || !resolvePreviewMediaMime(file.path)) return null;
  const name = file.path.split(/[\\/]/).pop();
  return <LocalMediaPreview path={file.path} name={name}
    fallback={<Button variant="ghost" size="sm" onClick={() => open(file.path)}>{name}</Button>} />;
}

/** Only explicit, local file references can request an opaque streaming URL. */
export function LocalMediaPreview(props: LocalMediaProps) {
  const offline = useContext(OfflineMarkdown);
  const allowed = useChatNativeFilesAllowed();
  const pane = useSlotSessionId();
  const sessionId = useAppStore(s => pane || s.activeSessionId);
  const root = useAppStore(s => s.workspace?.path);
  const media = resolvePreviewMediaMime(props.path, props.mimeType) ?? (props.name ? resolvePreviewMediaMime(props.name) : null);
  if (offline || !allowed || !media) return props.fallback ?? null;
  return <Player key={JSON.stringify([sessionId, root, props.path, media.mimeType])}
    {...props} mimeType={media.mimeType} sessionId={sessionId ?? undefined} />;
}

function Player({ path, name, mimeType, sessionId, fallback }: LocalMediaProps & { sessionId?: string }) {
  const { ref, near } = useTranscriptMediaProximity<HTMLSpanElement>();
  const [media, setMedia] = useState<Media | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!near || media || failed) return;
    let live = true;
    void api.fsReadMediaUrl(path, mimeType, sessionId, true).then(result => {
      if (!live) return;
      if (result.kind === "media") setMedia(result);
      else setFailed(true);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [near, path, mimeType, sessionId, media, failed]);
  if (failed) return fallback ?? null;
  const Block = media?.mediaKind === "video" ? VideoBlock : AudioBlock;
  return (
    <span ref={ref} className="chat-local-media">
      {media ? (
        <Block src={media.url} preload="metadata" aria-label={name || path.split(/[\\/]/).pop()}
          onError={() => setFailed(true)} />
      ) : fallback}
    </span>
  );
}
