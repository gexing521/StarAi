import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import {
  MAX_INLINED_IMAGE_HISTORY_BYTES, parseSessionLinks,
  type GroupDeliveryWarning, type MessageAttachment, type SessionDetail, type UiMessage,
} from "@pi-desktop/shared";
import { composerReferenceProject } from "../composer-file-references.ts";
import { readComposerPasteText } from "../composer-paste.ts";
import { fileLinePathInProject } from "../file-line-reference.ts";
import { replayPromptFilePath, replayPromptImage, type PreparedPromptAttachment } from "../prompt-attachments.ts";
import { SESSION_REFERENCE_TOTAL_LIMIT } from "../session-references.ts";
import type { KnowledgeHostClient } from "./employee-knowledge-service.ts";

// The loopback allows 32 MiB per request. Leave 4 MiB for text, tools and
// framing, then account for Base64 expansion before reading verified blobs.
const groupImageBudget = Math.min(MAX_INLINED_IMAGE_HISTORY_BYTES, 28 * 1024 * 1024 * 3 / 4);

export type GroupSource = {
  message: MessageAttachment; inlineData?: string; excerpt?: string;
  reference?: { label: "Audio" | "Video" | "Attached" | "Earlier"; path: string };
};
export type GroupInput = {
  sources: Map<UiMessage, GroupSource[]>;
  warnings: Set<GroupDeliveryWarning>;
  hasImages: boolean;
};

/** Known containers need format-specific tools. Never treat their headers as text. */
function binaryLabel(file: MessageAttachment) {
  const mime = file.mimeType?.toLowerCase() ?? "";
  if (mime.startsWith("audio/") || /\.(mp3|m4a|aac|wav|flac|ogg|oga|opus|aiff?|wma|amr|mid|midi)$/i.test(file.ref)) return "Audio";
  if (mime.startsWith("video/") || /\.(mp4|m4v|mov|avi|mkv|webm|flv|wmv|mpeg|mpg|3gp|m2ts)$/i.test(file.ref)) return "Video";
  if (/^application\/(?:pdf|zip|gzip|msword|vnd\.(?:ms-|openxmlformats|oasis\.))/i.test(mime) ||
      /\.(pdf|doc[xm]?|xls[xmb]?|ppt[xm]?|od[stp]|pages|numbers|key|epub|zip|rar|7z|tar|gz|bz2|xz|zst|psd|ai|sketch|fig|blend|indd|ttf|otf|woff2?|bin|exe|dmg|sqlite3?|db|parquet|wasm)$/i.test(file.ref)) return "Attached";
  return undefined;
}

function projectFile(session: SessionDetail, file: MessageAttachment) {
  const project = composerReferenceProject(session);
  return Boolean(project && fileLinePathInProject(resolve(project, file.ref), project));
}

/** Only current, structured references enter the same permission gate as a scoped Read. */
async function readProjectExcerpt(host: KnowledgeHostClient, session: SessionDetail, file: MessageAttachment) {
  if (!projectFile(session, file)) return;
  const range = file.lineRange;
  const args = { path: file.ref, offset: range ? range.start - 1 : 0, limit: range ? range.end - range.start + 1 : 120 };
  const result = await host.call<{
    ok?: boolean; isError?: boolean; content?: { content?: string; truncated?: boolean; totalLines?: number };
  }>("tools.execute", {
    sessionId: session.id, toolCallId: randomUUID(), toolName: "Read", mode: "agent", workspaceOnly: true, args,
  });
  const data = result?.content;
  if (!result?.ok || result.isError || typeof data?.content !== "string" || !data.content.trim()) return;
  return { text: data.content, truncated: data.truncated || (!range && (data.totalLines ?? 0) > args.limit) };
}

/** Build once after routing, share across employees and retries, never serialize this object. */
export async function prepareGroupInput(
  host: KnowledgeHostClient, dataDir: string, session: SessionDetail, history: readonly UiMessage[],
  current: UiMessage, prepared: readonly PreparedPromptAttachment[], routingText: string, signal: AbortSignal,
): Promise<GroupInput> {
  const sources = new Map<UiMessage, GroupSource[]>();
  const warnings = new Set<GroupDeliveryWarning>();
  let hasImages = false;
  // Count actual bytes, not attachment metadata. Current images have priority.
  let imageBytes = groupImageBudget - prepared.reduce((total, item) =>
    total + (item.inlineData ? Buffer.byteLength(item.inlineData, "base64") : 0), 0);
  let fileReads = 6;
  let fileChars = 16 * 1024;
  let sessionChars = SESSION_REFERENCE_TOTAL_LIMIT;
  const links = parseSessionLinks(routingText);
  if (links.some((id) => !current.attachments?.some((a) => a.kind === "session" && a.ref === id))) {
    warnings.add("sessionUnavailable");
  }
  for (const msg of [...history].reverse()) {
    if (msg.role !== "user" || !msg.attachments?.length || (msg.status && msg.status !== "complete")) continue;
    const items: GroupSource[] = [];
    sources.set(msg, items);
    for (const [index, attachment] of msg.attachments.entries()) {
      if (signal.aborted) return { sources, warnings, hasImages };
      const item: GroupSource = { message: attachment };
      items.push(item);
      if (attachment.kind === "image") {
        hasImages = true;
        if (msg === current) item.inlineData = prepared[index]?.inlineData;
        else if (imageBytes > 0) {
          const bytes = await replayPromptImage(dataDir, session.id, attachment, imageBytes).catch(() => undefined);
          if (bytes) {
            item.inlineData = bytes.toString("base64");
            imageBytes -= bytes.length;
          }
        }
        if (!item.inlineData) warnings.add("imageUnavailable");
      } else if (attachment.kind === "quote") {
        // Literal text, never a path to open or a session to resolve.
        item.excerpt = attachment.text;
      } else if (attachment.kind === "session") {
        item.excerpt = attachment.text?.slice(0, sessionChars);
        sessionChars -= item.excerpt?.length ?? 0;
        if (!attachment.text) warnings.add("sessionUnavailable");
        else if (item.excerpt !== attachment.text) warnings.add("excerptLimited");
      } else if (msg !== current) {
        // Never reopen historical sources on follow-up, or claim they vanished.
        item.reference = { label: "Earlier", path: attachment.inlinePath || attachment.name };
      } else {
        const label = !attachment.lineRange ? binaryLabel(attachment) : undefined;
        const metadataOnly = label || (attachment.localReference && !projectFile(session, attachment));
        const overBudget = fileReads <= 0 || fileChars <= 0;
        if (overBudget && !metadataOnly) warnings.add("excerptLimited");
        if (metadataOnly || overBudget) {
          if (attachment.lineRange) continue;
          const path = prepared[index]?.fallbackPath || await replayPromptFilePath(
            dataDir, session.id, composerReferenceProject(session), attachment,
          ).catch(() => undefined);
          if (path) item.reference = { label: label ?? "Attached", path };
          else warnings.add("fileUnavailable");
          continue;
        }
        fileReads--;
        const limit = Math.min(8192, fileChars);
        const paste = !attachment.lineRange && !attachment.localReference
          ? await readComposerPasteText(dataDir, session.id, attachment.ref, limit).catch(() => undefined)
          : undefined;
        const read = paste ?? await readProjectExcerpt(host, session, attachment).catch(() => undefined);
        if (!read) {
          warnings.add("fileUnavailable");
          continue;
        }
        item.excerpt = read.text.slice(0, limit);
        fileChars -= item.excerpt.length;
        if (read.truncated || read.text !== item.excerpt) warnings.add("excerptLimited");
      }
    }
  }
  return { sources, warnings, hasImages };
}

/**
 * Rebuild a stored request's attachments for a regenerated reply. Images are
 * replayed only from verified content-addressed blobs, never original paths.
 */
export async function replayStoredAttachments(
  dataDir: string, sessionId: string, message: UiMessage,
): Promise<PreparedPromptAttachment[]> {
  let budget = groupImageBudget;
  const out: PreparedPromptAttachment[] = [];
  for (const attachment of message.attachments ?? []) {
    const item: PreparedPromptAttachment = { message: attachment, fallbackPath: "" };
    if (attachment.kind === "image" && budget > 0) {
      const bytes = await replayPromptImage(dataDir, sessionId, attachment, budget).catch(() => undefined);
      if (bytes) {
        item.inlineData = bytes.toString("base64");
        budget -= bytes.length;
      }
    }
    out.push(item);
  }
  return out;
}
