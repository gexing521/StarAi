export type ChatQuote =
  | { kind: "text"; text: string }
  | { kind: "image"; path: string; name: string; mimeType?: string; size?: number; localReference?: string }
  | { kind: "file"; path: string; name: string; mimeType?: string; size?: number; localReference?: string; isImage?: boolean }
  | { kind: "directory"; path: string };

// Only a mounted composer can accept a request. No global pending value can be
// replayed after a switch, and no page script can synthesize a DOM event for it.
const receivers = new Map<string, (quote: ChatQuote) => void>();

export function receiveChatQuotes(sessionId: string, accept: (quote: ChatQuote) => void) {
  receivers.set(sessionId, accept);
  return () => {
    if (receivers.get(sessionId) === accept) receivers.delete(sessionId);
  };
}

export function requestChatQuote(sessionId: string, quote: ChatQuote): void {
  receivers.get(sessionId)?.(quote);
}
