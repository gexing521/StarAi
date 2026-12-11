/**
 * Session links (`pi-desktop://session/<id>`): the one way a conversation is
 * referenced from another one.
 *
 * The link is plain text the user pastes into a Composer draft (or copies from
 * the session row), so referencing a conversation adds no new Composer trigger
 * symbol: `@` stays files and `/` stays commands (see `composer-trigger.ts`).
 * Electron main turns the tokens it finds in a prompt into bounded session
 * references before the turn is dispatched; the renderer only formats and
 * recognizes them.
 */

/** Custom scheme reserved for PI-Desktop links (deep link registration is A). */
export const SESSION_LINK_SCHEME = "pi-desktop";
/** Path segment that marks a session link. */
export const SESSION_LINK_HOST = "session";
/** References one message may carry; the rest stay plain text in the draft. */
export const MAX_SESSION_LINKS_PER_MESSAGE = 4;
/** Session ids are UUIDs; remote ids use `remote:` and never match. */
const SESSION_LINK_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Sentence punctuation may close a token, but never take a prefix of a
 * remote id, query, fragment, dotted id or deeper path. */
const SESSION_LINK_PATTERN =
  /pi-desktop:\/\/session\/([A-Za-z0-9_-]{1,64})(?=[.,!;]*(?:$|[\s)\]}>"'`，。！？；：）】》」』”’]))/gu;

/** A session action starts a new prose token, not a URL query or a word. */
export function isSessionLinkStart(text: string, offset: number): boolean {
  return offset === 0 || /[\s(\[{<"'`，。！？；：（【《「『“‘]/u.test(text[offset - 1]);
}

/** The link a session row copies and a Composer draft accepts. */
export function formatSessionLink(sessionId: string): string {
  return `${SESSION_LINK_SCHEME}://${SESSION_LINK_HOST}/${sessionId}`;
}

/**
 * Every distinct session a draft references, in first-mention order. A trailing
 * `)` or `.` a sentence added is not part of the id: the id character class
 * already stops at those.
 */
export function parseSessionLinks(text: string): string[] {
  if (!text?.includes(`${SESSION_LINK_SCHEME}://`)) return [];
  const found: string[] = [];
  for (const match of text.matchAll(SESSION_LINK_PATTERN)) {
    const id = match[1];
    if (!isSessionLinkStart(text, match.index) || found.includes(id)) continue;
    found.push(id);
    if (found.length >= MAX_SESSION_LINKS_PER_MESSAGE) break;
  }
  return found;
}

/** Whether one token is a session link, used by renderer mention parsing. */
export function isSessionLinkToken(token: string): boolean {
  return parseSessionLinkToken(token) !== null;
}

/** The session id when the whole token is one session link, otherwise null. */
export function parseSessionLinkToken(text: string): string | null {
  const trimmed = text.trim();
  const prefix = `${SESSION_LINK_SCHEME}://${SESSION_LINK_HOST}/`;
  if (!trimmed.startsWith(prefix)) return null;
  const id = trimmed.slice(prefix.length);
  return SESSION_LINK_ID.test(id) ? id : null;
}

/** Every session link in `text` with the span it occupies, in text order. */
export function sessionLinkSpans(
  text: string,
): Array<{ id: string; start: number; end: number }> {
  if (!text?.includes(`${SESSION_LINK_SCHEME}://`)) return [];
  const spans: Array<{ id: string; start: number; end: number }> = [];
  for (const match of text.matchAll(SESSION_LINK_PATTERN)) {
    const id = match[1];
    if (!isSessionLinkStart(text, match.index)) continue;
    spans.push({ id, start: match.index, end: match.index + match[0].length });
  }
  return spans;
}
