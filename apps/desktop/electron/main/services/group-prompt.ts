import type { Context, ImageContent, Message as PiMessage, TextContent, UserMessage } from "@earendil-works/pi-ai";
import { visionFromModelConfig, type RuntimeProviderConfig } from "@pi-desktop/agent-runtime";
import { messageQuoteBlock, projectGroupHistoryForEmployee, splitInlineContent, type EmployeeProfile, type GroupRouteKind, type ProjectedHistoryMessage, type UiMessage } from "@pi-desktop/shared";
import type { GroupInput } from "./group-input.ts";

/** One roster line shared by every member prompt of a run. */
export function rosterLine(profiles: readonly EmployeeProfile[]): string {
  return profiles.map((m) => `${m.displayName}（${m.role || m.category}，id=${m.id}）`).join("、");
}

/** A regenerated reply keeps its route but not the original, unstored moderator note. */
export function regenerateInstruction(kind: GroupRouteKind): string {
  return kind === "summary"
    ? "Summarize consensus, differences and next steps. Do not introduce new topics."
    : "Write a fresh version of your reply to the latest request. Do not mention that it was rewritten.";
}

/** A filename can contain handles. Never route on a chip or feed filenames to the supervisor. */
export function groupRoutingText(message: UiMessage): string {
  if (!message.attachments?.length) return message.content;
  const text = splitInlineContent(message.content, message.attachments).parts
    .map((part) => part.kind === "text" ? part.text : " ").join("").trim();
  if (text) return text;
  const images = message.attachments.filter((a) => a.kind === "image").length;
  return images ? `[Image input: ${images}]` : `[File input: ${message.attachments.length}]`;
}

export function formatRecentTranscriptForRouter(messages: readonly UiMessage[]): string {
  return messages
    .filter((m) => (m.role === "user" || m.role === "assistant") && (m.content.trim() || m.attachments?.length)
      && (!m.status || m.status === "complete"))
    .slice(-8)
    .map((m) => {
      if (m.role === "user") return `[用户]: ${groupRoutingText(m).slice(0, 260)}`;
      const name = m.senderSnapshot?.displayName || m.senderEmployeeId || "助手";
      const text = m.content.length > 260 ? `${m.content.slice(0, 180)}…${m.content.slice(-79)}` : m.content;
      return `[${name}]: ${text}`;
    }).join("\n");
}

function userContent(
  turn: ProjectedHistoryMessage, history: readonly UiMessage[], input: GroupInput, vision: boolean,
): UserMessage["content"] {
  if (!turn.attachmentRanges?.length) return turn.content;
  const blocks: Array<TextContent | ImageContent> = [];
  const addText = (value: string) => {
    if (!value) return;
    const last = blocks.at(-1);
    if (last?.type === "text") last.text += value;
    else blocks.push({ type: "text", text: value });
  };
  let cursor = 0;
  for (const { start, end, index } of turn.attachmentRanges) {
    // Split only this user's original body, never a peer's or another turn's quote.
    addText(turn.content.slice(cursor, start));
    const sources = input.sources.get(history[index]) ?? [];
    const items = sources.map((source) => ({ ...source, inlinePath: source.message.inlinePath }));
    const { parts, trailing } = splitInlineContent(turn.content.slice(start, end), items);
    const addSource = ({ message, inlineData, excerpt, reference }: typeof items[number]) => {
      if (message.kind === "quote") {
        if (excerpt) addText(`\n\n${messageQuoteBlock(excerpt)}\n`);
        return;
      }
      if (message.kind === "image" && vision && inlineData) {
        blocks.push({ type: "image", data: inlineData, mimeType: message.mimeType || "image/png" });
        return;
      }
      if (reference) {
        const note = reference.label === "Earlier" ? "not reopened; availability unverified" : "content not embedded; inspect only with permitted tools";
        addText(`\n[${reference.label} file reference: ${JSON.stringify(reference.path)}; ${note}]\n`);
        return;
      }
      const name = message.inlinePath || message.name;
      if (excerpt) addText(`\n[Quoted ${message.kind}: ${name}]\n${excerpt}\n[End quote]\n`);
      else addText(`\n[${message.kind} unavailable: ${name}; ${message.kind === "image" && !vision ? "text-only model" : "content not supplied"}]\n`);
    };
    for (const part of parts) {
      if (part.kind === "text") addText(part.text);
      else addSource(part.attachment);
    }
    for (const item of trailing) addSource(item);
    cursor = end;
  }
  addText(turn.content.slice(cursor));
  return blocks.length === 1 && blocks[0].type === "text" ? blocks[0].text : blocks;
}

export function groupEmployeeContext(
  systemPrompt: string, history: readonly UiMessage[], employeeId: string, input: GroupInput,
  target: { providerId: string; modelId: string; provider: RuntimeProviderConfig }, instruction?: string,
): Context {
  const projected = projectGroupHistoryForEmployee(history, employeeId);
  const supportsVision = visionFromModelConfig(target.provider.modelConfig);
  // The history window can start midway through a turn. Never ask a strict
  // provider to complete an assistant prefill, including during synthesis.
  if (projected[0]?.role === "assistant") projected.shift();
  if (projected.at(-1)?.role !== "user") {
    projected.push({ role: "user", content: `[Moderator]: ${instruction || "Respond to the last request without repeating your previous reply."}` });
  }
  const now = Date.now();
  const messages: PiMessage[] = projected.map((item, idx) => {
    const timestamp = now - (projected.length - idx) * 10;
    if (item.role === "user") {
      return { role: "user", content: userContent(item, history, input, supportsVision), timestamp };
    }
    return {
      role: "assistant", content: [{ type: "text", text: item.content }], api: "openai-completions",
      provider: target.providerId || "starai", model: target.modelId || "group-history",
      usage: {
        input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop", timestamp,
    };
  });
  return { systemPrompt, messages };
}
