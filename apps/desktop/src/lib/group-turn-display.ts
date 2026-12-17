import { asksGroupUser, GROUP_USER_HANDLES } from "@pi-desktop/shared";
import type { AssistantTurnEntry } from "./assistant-turns";
import { endsInMarkdownParagraph } from "./markdown-blocks";

type Members = NonNullable<Parameters<typeof asksGroupUser>[1]>;

function visibleQuestion(text: string, streaming: boolean, members: Members): string {
  const trimmed = text.trimEnd();
  const start = trimmed.lastIndexOf("\n") + 1;
  const line = trimmed.slice(start).trimStart();
  if (!line.startsWith("@")) return text;

  const handle = GROUP_USER_HANDLES.find((name) => line.slice(1, name.length + 1).toLowerCase() === name);
  const partial = streaming && trimmed === text && !handle &&
    GROUP_USER_HANDLES.some((name) => name.startsWith(line.slice(1).toLowerCase()));
  if (!partial && (!handle || !asksGroupUser(line, members))) return text;

  // Check the marker's Markdown context, not the question still arriving after it.
  const marker = trimmed.length - line.length;
  if (marker && !endsInMarkdownParagraph(text.slice(0, marker + 1))) return text;
  const before = text.slice(0, start);
  if (!handle) return before;
  return before + text.slice(marker + 1 + handle.length).replace(/^[^\S\n]*[,，、:：]?[^\S\n]*/u, "");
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
