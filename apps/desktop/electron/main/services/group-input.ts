import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import {
  MAX_INLINE_IMAGE_BYTES, parseSessionLinks,
  type GroupDeliveryWarning, type MessageAttachment, type SessionDetail, type UiMessage,
} from "@pi-desktop/shared";
import { composerReferenceProject } from "../composer-file-references.ts";
import { readComposerPasteText } from "../composer-paste.ts";
import { fileLinePathInProject } from "../file-line-reference.ts";
import { replayPromptFilePath, replayPromptImage, type PreparedPromptAttachment } from "../prompt-attachments.ts";
import { SESSION_REFERENCE_TOTAL_LIMIT } from "../session-references.ts";
import type { KnowledgeHostClient } from "./employee-knowledge-service.ts";

export type GroupSource = { message: MessageAttachment; inlineData?: string; excerpt?: string; audioPath?: string };
export type GroupInput = {
  sources: Map<UiMessage, GroupSource[]>;
  warnings: Set<GroupDeliveryWarning>;
  hasImages: boolean;
};

function isAudioReference(file: MessageAttachment) {
  return !file.lineRange && (file.mimeType?.startsWith("audio/") || /\.(mp3|m4a|aac|wav|flac|ogg|opus|aiff|wma)$/i.test(file.ref));
}

/** Only current, structured references enter the same permission gate as a scoped Read. */
async function readProjectExcerpt(host: KnowledgeHostClient, session: SessionDetail, file: MessageAttachment) {
  const project = composerReferenceProject(session);
  if (!project || !fileLinePathInProject(resolve(project, file.ref), project)) return;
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
  let imageSlots = 4;
  let imageBytes = MAX_INLINE_IMAGE_BYTES;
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
        else if (imageSlots > 0 && imageBytes > 0) {
          imageSlots--;
          const bytes = await replayPromptImage(dataDir, session.id, attachment, imageBytes).catch(() => undefined);
          if (bytes) {
            item.inlineData = bytes.toString("base64");
            imageBytes -= bytes.length;
          }
        }
        if (!item.inlineData) warnings.add("imageUnavailable");
      } else if (attachment.kind === "session") {
        item.excerpt = attachment.text?.slice(0, sessionChars);
        sessionChars -= item.excerpt?.length ?? 0;
        if (!attachment.text) warnings.add("sessionUnavailable");
        else if (item.excerpt !== attachment.text) warnings.add("excerptLimited");
      } else if (msg === current) {
        if (isAudioReference(attachment)) {
          item.audioPath = prepared[index]?.fallbackPath || await replayPromptFilePath(
            dataDir, session.id, composerReferenceProject(session), attachment,
          ).catch(() => undefined);
          if (!item.audioPath) warnings.add("fileUnavailable");
          continue;
        }
        if (fileReads-- <= 0 || fileChars <= 0) {
          warnings.add("excerptLimited");
          continue;
        }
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
  let budget = MAX_INLINE_IMAGE_BYTES;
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
