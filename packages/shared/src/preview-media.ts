/** Shared by link dispatch, the file tab and the main-process media allowlist. */
const mediaTypes = new Map([
  ["mp3", "audio/mpeg"], ["wav", "audio/wav"], ["m4a", "audio/mp4"],
  ["aac", "audio/aac"], ["flac", "audio/flac"], ["ogg", "audio/ogg"],
  ["oga", "audio/ogg"], ["opus", "audio/ogg"], ["weba", "audio/webm"],
  ["mp4", "video/mp4"], ["m4v", "video/mp4"], ["webm", "video/webm"],
  ["ogv", "video/ogg"], ["mov", "video/quicktime"], ["mkv", "video/x-matroska"],
  ["avi", "video/x-msvideo"],
]);
const mediaMimeTypes = new Set(mediaTypes.values());
const aliases = new Map([
  ["audio/x-wav", "audio/wav"], ["audio/wave", "audio/wav"],
  ["audio/x-m4a", "audio/mp4"], ["audio/mp3", "audio/mpeg"],
  ["audio/x-flac", "audio/flac"], ["audio/opus", "audio/ogg"],
  ["video/x-m4v", "video/mp4"],
]);

/** Pick the first registered extension for a verified, extensionless media blob. */
export function previewMediaExtension(mimeType?: string): string | undefined {
  const type = resolvePreviewMediaMime("", mimeType)?.mimeType;
  if (!type) return;
  for (const [extension, mime] of mediaTypes) {
    if (type === mime) return extension;
  }
}

export function resolvePreviewMediaMime(
  path: string,
  mimeType?: string,
): { mimeType: string; mediaKind: "audio" | "video" } | null {
  const leaf = path.split(/[\\/]/).pop() ?? "";
  const dot = leaf.lastIndexOf(".");
  const declared = typeof mimeType === "string" ? mimeType.split(";", 1)[0].trim().toLowerCase() : "";
  // Only extensionless attachments may use a declared type. A conflicting
  // declaration must never turn an HTML file or script into a media stream.
  const resolved = dot >= 0 ? mediaTypes.get(leaf.slice(dot + 1).toLowerCase()) : aliases.get(declared) ?? declared;
  if (!resolved || !mediaMimeTypes.has(resolved)) return null;
  return { mimeType: resolved, mediaKind: resolved.startsWith("video/") ? "video" : "audio" };
}
