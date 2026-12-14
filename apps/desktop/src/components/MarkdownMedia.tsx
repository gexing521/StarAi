import { createContext, useContext, type ComponentProps } from "react";

// File previews must never load network resources just by opening a document.
export const OfflineMarkdown = createContext(false);

export function AudioBlock({ node: _node, src, ...rest }: ComponentProps<"audio"> & { node?: unknown }) {
  if (useContext(OfflineMarkdown)) return null;
  return (
    <div className="chat-audio">
      <audio controls preload="metadata" src={typeof src === "string" ? src : ""} {...rest} />
    </div>
  );
}

export function VideoBlock({ node: _node, src, ...rest }: ComponentProps<"video"> & { node?: unknown }) {
  if (useContext(OfflineMarkdown)) return null;
  return (
    <div className="chat-video">
      <video controls preload="metadata" src={typeof src === "string" ? src : ""} {...rest} />
    </div>
  );
}
