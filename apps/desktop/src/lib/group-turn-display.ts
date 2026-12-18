import { groupUserQuestion, GROUP_USER_HANDLES } from "@pi-desktop/shared";
import type { AssistantTurnEntry } from "./assistant-turns";
import { endsInMarkdownParagraph } from "./markdown-blocks";

type Members = NonNullable<Parameters<typeof groupUserQuestion>[1]>;

/** Before the first answer token a public summary has an activity part only. */
export function groupTurnSender(parts: AssistantTurnEntry["parts"]) {
  let pending;
  for (const part of parts) {
    if (part.kind === "message" && part.message.senderSnapshot) return part.message;
    if (!pending && part.kind === "activity") {
      pending = part.items.find(item => item.kind === "thinking" && item.message.senderSnapshot)?.message;
    }
  }
  return pending;
}

function visibleQuestion(text: string, streaming: boolean, members: Members): string {
  if (!text.includes("@")) return text;
  const marker = groupUserQuestion(text, members)?.marker;
  if (marker) {
    const [start, end] = marker;
    if (start && !endsInMarkdownParagraph(text.slice(0, start) + "@")) return text;
    return text.slice(0, start) + text.slice(end);
  }
  if (!streaming) return text;
  const start = text.lastIndexOf("\n") + 1;
  const line = text.slice(start).trimStart();
  const partial = line.startsWith("@") && GROUP_USER_HANDLES.some(name =>
    line.length <= name.length && name.startsWith(line.slice(1).toLowerCase()));
  return partial && endsInMarkdownParagraph(text.slice(0, text.length - line.length + 1)) ? text.slice(0, start) : text;
}

/** Keep the stored reply intact for routing; the bubble and Copy share this view. */
export function visibleGroupTurn(entry: AssistantTurnEntry, members: Members): AssistantTurnEntry {
  let parts: AssistantTurnEntry["parts"] | undefined;
  entry.parts.forEach((part, index) => {
    if (part.kind !== "message") return;
    const { message } = part;
    if (message.role !== "assistant" || !message.senderEmployeeId || !message.content) return;
    const content = visibleQuestion(message.content, message.status === "streaming", members);
    if (content === message.content) return;
    parts ??= entry.parts.slice();
    parts[index] = { ...part, message: { ...message, content } };
  });
  return parts ? { ...entry, parts } : entry;
}
