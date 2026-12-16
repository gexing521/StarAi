import type { Context, ImageContent, Message as PiMessage, TextContent, UserMessage } from "@earendil-works/pi-ai";
import { visionFromModelConfig, type RuntimeProviderConfig } from "@pi-desktop/agent-runtime";
import { projectGroupHistoryForEmployee, splitInlineContent, type ProjectedHistoryMessage, type UiMessage } from "@pi-desktop/shared";
import { appendPromptFallbackPaths, type PreparedPromptAttachment } from "../prompt-attachments.ts";

/** Run-local bytes never become part of the persisted history or renderer events. */
export type GroupInput = {
  message: UiMessage;
  attachments: readonly PreparedPromptAttachment[];
};

/** A filename can contain handles, including broadcast handles. Never route on a chip. */
export function groupRoutingText(message: UiMessage): string {
  if (!message.attachments?.length) return message.content;
  return splitInlineContent(message.content, message.attachments).parts
    .map((part) => part.kind === "text" ? part.text : " ").join("").trim();
}

export function formatRecentTranscriptForRouter(messages: readonly UiMessage[]): string {
  return messages
    .filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim()
      && (!m.status || m.status === "complete"))
    .slice(-8)
    .map((m) => {
      if (m.role === "user") return `[用户]: ${groupRoutingText(m).slice(0, 260)}`;
      const name = m.senderSnapshot?.displayName || m.senderEmployeeId || "助手";
      return `[${name}]: ${m.content.slice(0, 260)}`;
    })
    .join("\n");
}

function userContent(
  turn: ProjectedHistoryMessage,
  prepared: readonly PreparedPromptAttachment[],
  supportsVision: boolean,
): UserMessage["content"] {
  if (!turn.inputRange) return turn.content;
  // Only split the original user body: peers and earlier turns may quote the same path.
  const { start, end } = turn.inputRange;
  const before = turn.content.slice(0, start);
  const after = turn.content.slice(end);
  const attachments = supportsVision ? prepared : prepared.map(({ message, fallbackPath }) => ({ message, fallbackPath }));
  const text = appendPromptFallbackPaths(turn.content.slice(start, end), attachments);
  const images = supportsVision ? prepared.flatMap(({ message, inlineData }) => {
    if (message.kind !== "image" || !inlineData) return [];
    const block: ImageContent = { type: "image", data: inlineData, mimeType: message.mimeType || "image/png" };
    return [{ inlinePath: message.inlinePath, block }];
  }) : [];
  if (!images.length) return before + text + after;

  const { parts, trailing } = splitInlineContent(text, images);
  const blocks: Array<TextContent | ImageContent> = [];
  const addText = (value: string) => {
    if (!value) return;
    const last = blocks.at(-1);
    if (last?.type === "text") last.text += value;
    else blocks.push({ type: "text", text: value });
  };
  addText(before);
  for (const part of parts) {
    if (part.kind === "text") addText(part.text);
    else blocks.push(part.attachment.block);
  }
  for (const image of trailing) blocks.push(image.block);
  addText(after);
  return blocks;
}

export function groupEmployeeContext(
  systemPrompt: string,
  history: readonly UiMessage[],
  employeeId: string,
  input: GroupInput,
  target: { providerId: string; modelId: string; provider: RuntimeProviderConfig },
): Context {
  const projected = projectGroupHistoryForEmployee(history, employeeId, input.attachments.length ? input.message : undefined);
  const supportsVision = visionFromModelConfig(target.provider.modelConfig);
  const now = Date.now();
  const messages: PiMessage[] = projected.map((item, idx) => {
    const timestamp = now - (projected.length - idx) * 10;
    if (item.role === "user") {
      return { role: "user", content: userContent(item, input.attachments, supportsVision), timestamp };
    }
    return {
      role: "assistant",
      content: [{ type: "text", text: item.content }],
      api: "openai-completions",
      provider: target.providerId || "starai",
      model: target.modelId || "group-history",
      usage: {
        input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp,
    };
  });
  return { systemPrompt, messages };
}
