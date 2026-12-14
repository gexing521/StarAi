const mimeTypes = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pdf: "application/pdf",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  md: "text/markdown",
} as const;

export type DocumentFormat = keyof typeof mimeTypes;
export type DocumentRead = {
  kind: "document";
  format: Exclude<DocumentFormat, "md">;
  bytes: Uint8Array;
  size: number;
} | { kind: "tooLarge"; size: number };

/** A MIME hint is meaningful only on a content-addressed attachment. */
export function documentFormat(path: string, mimeType?: string): DocumentFormat | undefined {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
  if (ext === "markdown") return "md";
  const formats = Object.keys(mimeTypes) as DocumentFormat[];
  if (ext) return formats.find((format) => format === ext);
  if (!/(?:^|[\\/])attachments[\\/][a-f0-9]{64}$/i.test(path)) return;
  const declared = typeof mimeType === "string" ? mimeType.split(";", 1)[0].trim().toLowerCase() : "";
  return formats.find((format) => mimeTypes[format] === declared);
}
