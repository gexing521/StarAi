/**
 * Prompt attachment preparation for the main process.
 *
 * Resolves renderer-supplied attachment paths against the session roots
 * (project, session scratch, content-addressed attachments), stores image
 * bytes as content-addressed blobs, and decides whether an image is inlined
 * for a vision-capable model or handed to the agent as a file reference.
 */
import { createHash } from "node:crypto";
import {
  constants as fsConstants,
  createReadStream,
  existsSync,
  mkdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { copyFile, readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { MAX_FILE_BYTES } from "./composer-paste.ts";
import { readComposerSourceImage, resolveComposerFileReference } from "./composer-file-references.ts";
import {
  ErrorCodes,
  MESSAGE_QUOTE_LIMIT,
  validMessageQuote,
  appendLocalFileReferenceContext,
  fileLineLabel,
  MAX_FILE_LINE_REFERENCES,
  parseFileLineRange,
  formatFileInsert,
  formatPromptPathText,
  imageExceedsInlineDimensions,
  isSvgAttachment,
  locateInlinePromptPaths,
  probeImageDimensions,
  SVG_MIME_TYPE,
  MAX_INLINE_IMAGE_BYTES,
  type AgentPromptAttachment,
  type MessageAttachment,
} from "@pi-desktop/shared";
import { fileLinePathInProject } from "./file-line-reference.ts";

export { MAX_INLINE_IMAGE_BYTES } from "@pi-desktop/shared";

const IMAGE_EXTENSIONS = new Set([
  "avif",
  "bmp",
  "gif",
  "heic",
  "jpeg",
  "jpg",
  "png",
  "tif",
  "tiff",
  "webp",
]);
const IMAGE_MIME_TYPES = new Set([
  "image/avif",
  "image/bmp",
  "image/gif",
  "image/heic",
  "image/jpeg",
  "image/png",
  "image/tiff",
  "image/webp",
]);
const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  heic: "image/heic",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  tif: "image/tiff",
  tiff: "image/tiff",
  webp: "image/webp",
};
type PromptPath = {
  absolute: string;
  root: "project" | "scratch" | "attachment";
};

export type PreparedPromptAttachment = {
  message: MessageAttachment;
  fallbackPath: string;
  inlineData?: string;
};

function pathInside(root: string, candidate: string): boolean {
  const child = relative(root, candidate);
  return child === "" || (!child.startsWith("..") && !isAbsolute(child));
}

function canonicalPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function promptMimeType(path: string, supplied?: string, name?: string): string {
  if (isSvgAttachment(supplied, path, name)) return SVG_MIME_TYPE;
  const value = supplied?.trim().toLowerCase();
  if (value) return value;
  const extension = path.split(".").at(-1)?.toLowerCase() ?? "";
  return IMAGE_MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
}

function isImagePromptAttachment(
  attachment: AgentPromptAttachment,
  path: string,
): boolean {
  const mimeType = promptMimeType(path, attachment.mimeType, attachment.name);
  if (mimeType === SVG_MIME_TYPE) return false;
  const extension = path.split(".").at(-1)?.toLowerCase() ?? "";
  return (
    attachment.kind === "image" ||
    mimeType.startsWith("image/") ||
    IMAGE_MIME_TYPES.has(mimeType) ||
    IMAGE_EXTENSIONS.has(extension)
  );
}

function resolvePromptPath(
  dataRoot: string,
  sessionId: string,
  projectPath: string | null | undefined,
  rawPath: string,
): PromptPath | undefined {
  const trimmed = rawPath.trim();
  if (!trimmed) return undefined;
  const scratchRoot = join(dataRoot, "scratch", sessionId);
  const attachmentRoot = join(dataRoot, "attachments");
  const roots: Array<{ path: string; root: PromptPath["root"] }> = [
    { path: scratchRoot, root: "scratch" },
    { path: attachmentRoot, root: "attachment" },
    ...(projectPath ? [{ path: projectPath, root: "project" as const }] : []),
  ];
  const candidate = isAbsolute(trimmed)
    ? resolve(trimmed)
    : trimmed.startsWith("attachments/")
      ? resolve(dataRoot, trimmed)
      : projectPath
        ? resolve(projectPath, trimmed)
        : undefined;
  if (!candidate) return undefined;
  const realCandidate = canonicalPath(candidate);
  if (!realCandidate) return undefined;
  for (const entry of roots) {
    const realRoot = canonicalPath(entry.path);
    if (realRoot && pathInside(realRoot, realCandidate)) {
      try {
        if (!statSync(realCandidate).isFile()) return undefined;
      } catch {
        return undefined;
      }
      return { absolute: realCandidate, root: entry.root };
    }
  }
  return undefined;
}

/** Replay only a verified content-addressed image, never its original path. */
export async function replayPromptImage(dataRoot: string, sessionId: string, image: PreparedPromptAttachment["message"], budget: number) {
  if (image.kind !== "image" || !/^attachments\/[a-f0-9]{64}$/.test(image.ref) ||
      !IMAGE_MIME_TYPES.has(image.mimeType ?? "") || isSvgAttachment(image.mimeType, image.ref, image.name)) return;
  const source = resolvePromptPath(dataRoot, sessionId, null, image.ref);
  const attachmentsRoot = canonicalPath(join(dataRoot, "attachments"));
  if (
    source?.root !== "attachment" ||
    !attachmentsRoot ||
    source.absolute !== join(attachmentsRoot, image.ref.slice("attachments/".length))
  ) return;
  if (statSync(source.absolute).size > Math.min(budget, MAX_INLINE_IMAGE_BYTES)) return;
  const bytes = await readFile(source.absolute);
  if (!bytes.length || bytes.length > Math.min(budget, MAX_INLINE_IMAGE_BYTES) ||
      `attachments/${createHash("sha256").update(bytes).digest("hex")}` !== image.ref ||
      imageExceedsInlineDimensions(probeImageDimensions(bytes))) return;
  return bytes;
}

function displayPromptPath(
  promptPath: PromptPath,
  projectPath: string | null | undefined,
): string {
  if (promptPath.root !== "project" || !projectPath) return promptPath.absolute;
  const relativePath = relative(projectPath, promptPath.absolute);
  return relativePath && !relativePath.startsWith("..")
    ? relativePath
    : promptPath.absolute;
}

/** Revalidate a stored file reference without reading bytes or trusting an inline label. */
export async function replayPromptFilePath(
  dataRoot: string, sessionId: string, projectPath: string | null | undefined, file: MessageAttachment,
) {
  if (file.kind !== "file" || file.lineRange) return;
  if (file.localReference !== undefined) {
    const source = await resolveComposerFileReference(dataRoot, projectPath, file.ref, file.localReference, sessionId);
    return source.kind === "file" ? source.path : undefined;
  }
  const source = resolvePromptPath(dataRoot, sessionId, projectPath, file.ref);
  return source && displayPromptPath(source, projectPath);
}

function ensureAttachmentBlob(dataRoot: string, bytes: Buffer): string {
  const hash = createHash("sha256").update(bytes).digest("hex");
  const root = join(dataRoot, "attachments");
  mkdirSync(root, { recursive: true });
  const target = join(root, hash);
  if (!existsSync(target)) {
    try {
      writeFileSync(target, bytes, { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
    }
  }
  return `attachments/${hash}`;
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  const stream = createReadStream(path);
  for await (const chunk of stream) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

async function ensureAttachmentBlobFromFile(
  dataRoot: string,
  source: string,
): Promise<string> {
  const hash = await hashFile(source);
  const root = join(dataRoot, "attachments");
  mkdirSync(root, { recursive: true });
  const target = join(root, hash);
  if (!existsSync(target)) {
    try {
      await copyFile(source, target, fsConstants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
    }
  }
  return `attachments/${hash}`;
}

async function fallbackPathForStoredAttachment(
  dataRoot: string,
  sessionId: string,
  source: PromptPath,
  name: string,
): Promise<string> {
  if (source.root !== "attachment") return source.absolute;
  const root = join(dataRoot, "scratch", sessionId, "replayed");
  mkdirSync(root, { recursive: true });
  const safeName = name.replace(/[^\p{L}\p{N}._-]+/gu, "_") || "attachment";
  const target = join(root, `${safeName}-${createHash("sha256").update(source.absolute).digest("hex").slice(0, 12)}`);
  if (!existsSync(target)) {
    try {
      await copyFile(source.absolute, target, fsConstants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
    }
  }
  return target;
}

/** A replayed blob may occupy the original source's marker in edited text.
 * This value is used only for locating text, never for filesystem access.
 */
function attachmentMarkerPath(attachment: AgentPromptAttachment): string {
  const marker = attachment.inlinePath;
  if (attachment.kind !== "image" || !/^attachments\/[0-9a-f]{64}$/.test(attachment.path) ||
      typeof marker !== "string" || !marker.startsWith("@") || /[\0\r\n]/.test(marker)) return attachment.path;
  const path = marker.startsWith('@"') && marker.endsWith('"')
    ? marker.slice(2, -1)
    : marker.slice(1);
  return path && formatPromptPathText(path) === marker ? path : attachment.path;
}

export async function preparePromptAttachments(
  dataRoot: string,
  sessionId: string,
  projectPath: string | null | undefined,
  attachments: readonly AgentPromptAttachment[],
  /** Mixed group launches need both inline bytes and a usable path for text-only peers. */
  supportsVision: boolean | "mixed",
  /**
   * The prompt text this input carries, with the attachment chips the Composer
   * left inline. An image named there keeps that text on the durable message and
   * in the prompt, instead of being appended after the body.
   */
  promptContent: string,
): Promise<PreparedPromptAttachment[]> {
  const prepared: PreparedPromptAttachment[] = [];
  let quoteChars = 0;
  for (const item of attachments) {
    if (item.kind !== "quote") continue;
    if (!validMessageQuote(item) || (quoteChars += item.text!.length) > MESSAGE_QUOTE_LIMIT) {
      throw Object.assign(new Error("Invalid or oversized message quote"), { errorCode: ErrorCodes.INVALID_ARGUMENT });
    }
  }
  if (attachments.filter(attachment => attachment.lineRange !== undefined).length > MAX_FILE_LINE_REFERENCES) {
    throw Object.assign(new Error("Too many file line references"), { errorCode: ErrorCodes.INVALID_ARGUMENT });
  }
  // Reference order is the user's order, so each entry takes the next matching
  // `@path` text the prompt holds.
  const inlineSpans = locateInlinePromptPaths(
    promptContent,
    attachments.map(item => item.kind === "quote" || item.quoted ? undefined : attachmentMarkerPath(item)),
  );
  for (const [index, attachment] of attachments.entries()) {
    if (attachment.kind === "quote") {
      prepared.push({ message: { kind: "quote", ref: "", name: "Quote", text: attachment.text }, fallbackPath: "" });
      continue;
    }
    if (attachment.lineRange !== undefined) {
      if (attachment.localReference !== undefined) {
        throw Object.assign(new Error("File references cannot combine a line range and local reference"), {
          errorCode: ErrorCodes.INVALID_ARGUMENT,
        });
      }
      const lineRange = parseFileLineRange(attachment.lineRange);
      if (!lineRange || attachment.kind !== "file" || !fileLinePathInProject(attachment.path, projectPath ?? null)) {
        throw Object.assign(new Error("Invalid file line reference for the session project"), {
          errorCode: ErrorCodes.INVALID_ARGUMENT,
        });
      }
      const name = attachment.name || attachment.path.split(/[\\/]/).at(-1) || "file";
      const inlinePath = fileLineLabel(attachment.path, lineRange);
      prepared.push({
        message: { kind: "file", name, ref: attachment.path, lineRange, inlinePath },
        fallbackPath: attachment.path,
      });
      continue;
    }
    if (attachment.localReference !== undefined) {
      const file = await resolveComposerFileReference(dataRoot, projectPath, attachment.path, attachment.localReference, sessionId);
      if (file.kind === "image") {
        const bytes = await readComposerSourceImage(file, MAX_FILE_BYTES);
        if (!bytes) throw new Error("referenced image changed before sending");
        prepared.push({
          message: {
            kind: "image", name: file.name, ref: ensureAttachmentBlob(dataRoot, bytes),
            mimeType: file.mimeType, size: bytes.length,
            ...(inlineSpans[index] ? { inlinePath: formatPromptPathText(file.path) } : {}),
          },
          fallbackPath: file.path,
          ...(supportsVision && bytes.length <= MAX_INLINE_IMAGE_BYTES && !imageExceedsInlineDimensions(probeImageDimensions(bytes))
            ? { inlineData: bytes.toString("base64") } : {}),
        });
        continue;
      }
      prepared.push({
        message: {
          kind: "file", name: file.name, ref: file.path, mimeType: file.mimeType,
          size: file.size, localReference: file.localReference,
          ...(inlineSpans[index] ? { inlinePath: formatPromptPathText(file.path) } : {}),
        },
        fallbackPath: file.path,
      });
      continue;
    }
    const source = resolvePromptPath(dataRoot, sessionId, projectPath, attachment.path);
    if (!source) {
      throw Object.assign(new Error(`Attachment path is outside the session roots: ${attachment.path}`), {
        errorCode: ErrorCodes.PATH_OUTSIDE_WORKSPACE,
      });
    }
    const name = attachment.name.trim() || source.absolute.split(/[\\/]/).at(-1) || "attachment";
    const mimeType = promptMimeType(source.absolute, attachment.mimeType, name);
    const isImage = isImagePromptAttachment(attachment, source.absolute);
    if (!isImage) {
      prepared.push({
        message: {
          kind: "file",
          name,
          ref: attachment.path,
          ...(supportsVision === "mixed" && inlineSpans[index] ? { inlinePath: promptContent.slice(inlineSpans[index].start, inlineSpans[index].end) } : {}),
          ...(mimeType !== "application/octet-stream" ? { mimeType } : {}),
          ...(Number.isFinite(attachment.size) ? { size: attachment.size } : {}),
        },
        fallbackPath: mimeType === SVG_MIME_TYPE && source.root === "attachment"
          ? await fallbackPathForStoredAttachment(dataRoot, sessionId, source, name)
          : displayPromptPath(source, projectPath),
      });
      continue;
    }

    const size = statSync(source.absolute).size;
    const read = supportsVision && size <= MAX_INLINE_IMAGE_BYTES
      ? await readFile(source.absolute)
      : undefined;
    // A provider rejects an image past its pixel limit even when the bytes are
    // small; it takes the `@path` fallback instead of poisoning history (#1913).
    const bytes = read && !imageExceedsInlineDimensions(probeImageDimensions(read))
      ? read
      : undefined;
    const inline = bytes !== undefined;
    const ref =
      source.root === "attachment" && attachment.path.trim().startsWith("attachments/")
        ? attachment.path.trim()
        : read
          ? ensureAttachmentBlob(dataRoot, read)
          : await ensureAttachmentBlobFromFile(dataRoot, source.absolute);
    // The user's own position for this image: the draft named its path between
    // words, so the text stays in the prompt and the transcript renders the
    // image there.
    const span = inlineSpans[index];
    const inlinePath = span ? promptContent.slice(span.start, span.end) : undefined;
    const fallbackPath = inline && supportsVision !== "mixed"
      ? displayPromptPath(source, projectPath)
      : await fallbackPathForStoredAttachment(
          dataRoot,
          sessionId,
          source,
          name,
        );
    prepared.push({
      message: {
        kind: "image",
        name,
        ref,
        mimeType,
        size,
        ...(inlinePath ? { inlinePath } : {}),
      },
      fallbackPath,
      ...(bytes
        ? { inlineData: bytes.toString("base64") }
        : {}),
    });
  }
  return prepared;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Use the renderer's id for the new user row when it is a UUID the session
 * does not already hold (D288); otherwise mint one. The renderer inserted its
 * optimistic row under that id, so the durable echo lands on the same row.
 */
export function durableUserMessageId(
  requested: unknown,
  existing: ReadonlyArray<{ id?: unknown }>,
): string {
  if (
    typeof requested === "string" &&
    UUID_PATTERN.test(requested) &&
    !existing.some((message) => message?.id === requested)
  ) {
    return requested;
  }
  return crypto.randomUUID();
}

export function appendPromptFallbackPaths(
  content: string,
  attachments: readonly PreparedPromptAttachment[],
): string {
  const paths = attachments
    .filter(({ message }) => message.kind !== "quote")
    .filter((attachment) => !attachment.inlineData && !attachment.message.localReference && !attachment.message.lineRange)
    // A path the prompt already names at the user's own position needs no second
    // copy at the end; a rewritten fallback (a replayed copy) still travels.
    .filter(
      (attachment) =>
        attachment.message.inlinePath !== formatPromptPathText(attachment.fallbackPath),
    )
    .map((attachment) => formatFileInsert(attachment.fallbackPath, "file"))
    .join("")
    .trim();
  const text = content.trim();
  return appendLocalFileReferenceContext([text, paths].filter(Boolean).join("\n"),
    attachments.map(attachment => ({ ...attachment.message, path: attachment.fallbackPath })));
}

/** Normal sends and steering must expose the same attachment subset to the sidecar. */
export function runtimePromptAttachments(prepared: readonly PreparedPromptAttachment[]) {
  return prepared.filter(({ message, inlineData }) => inlineData || message.lineRange || message.kind === "quote")
    .map(({ message, inlineData }) => ({
      path: message.ref, name: message.name, kind: message.kind,
      mimeType: message.mimeType, size: message.size, data: inlineData,
      ...(message.kind === "quote" ? { text: message.text } : {}),
      ...(message.lineRange ? { lineRange: message.lineRange } : {}),
      ...(message.inlinePath ? { inlinePath: message.inlinePath } : {}),
    }));
}
