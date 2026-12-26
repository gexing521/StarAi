import { useEffectEvent, useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import { MESSAGE_QUOTE_LIMIT, type MessageAttachment } from "@pi-desktop/shared";
import { IconClose, IconImage } from "../../../components/icons";
import { TooltipButton } from "../../../components/ui";
import { receiveChatQuotes, type ChatQuote } from "../../../lib/chat-quote";
import { sessionAllows } from "../../../lib/remote-session-safety";
import { useAppStore } from "../../../stores/app-store";
import {
  createFileReference,
  editorSelectionRange,
  formatDroppedDirectoryPath,
  isImageFilePath,
  nextChipToken,
  readEditorValue,
  setEditorCaret,
} from "./editor";
import type { ComposerDraftController } from "./hooks/useComposerDraft";
import "../../../styles/chat-quotes.css";

/** Plain text only. In particular, never linkify a quoted path or render its Markdown. */
function QuoteText({ text }: { text: string }) {
  return (
    <details className="chat-quote-text">
      <summary dir="auto">{text.slice(0, 300).replace(/\s+/g, " ")}{text.length > 300 ? "…" : ""}</summary>
      <div dir="auto">{text}</div>
    </details>
  );
}

export function SentMessageQuotes({ attachments }: { attachments?: readonly MessageAttachment[] }) {
  const quotes = attachments?.filter(item => item.kind === "quote" && item.text);
  return quotes?.length ? (
    <div className="sent-message-quotes" data-message-quotes="">
      {quotes.map((item, index) => <QuoteText key={index} text={item.text!} />)}
    </div>
  ) : null;
}

export function ChatQuotes({ draft, blocked, onEdit }: {
  draft: ComposerDraftController;
  blocked: boolean;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const { referenceSessionId: sessionId, imagePreview } = draft;
  const accept = useEffectEvent((quote: ChatQuote) => {
    const state = useAppStore.getState();
    const session = state.sessions.find(item => item.id === sessionId);
    const editor = draft.ref.current;
    if (!editor || !session || state.activeSessionId !== sessionId || state.selectingSessionId ||
        session.source === "pi-native" || !sessionAllows(session, "canAttach") || !sessionAllows(session, "canPrompt")) return;
    if (quote.kind === "text") {
      if (!quote.text.trim()) return;
      const used = draft.fileReferencesRef.current.reduce((sum, item) =>
        sum + (item.sessionId === sessionId ? item.text?.length ?? 0 : 0), 0);
      if (used + quote.text.length > MESSAGE_QUOTE_LIMIT) {
        state.showToast(t("chat.quoteTooLong"), { variant: "info" });
        return;
      }
    } else if (session.remoteWorkspace || !sessionAllows(session, "canUseLocalTools") ||
        !quote.path.trim() || /^(?:https?|data|blob|file):/i.test(quote.path.trim())) return;

    if (quote.kind === "file" || quote.kind === "directory") {
      const source = readEditorValue(editor);
      const focused = document.activeElement === editor;
      const { start, end } = focused
        ? editorSelectionRange(editor)
        : { start: source.length, end: source.length };
      const prefix = start > 0 && !/\s$/.test(source.slice(0, start)) ? " " : "";
      const suffix = end < source.length && !/^\s/.test(source.slice(end)) ? " " : " ";
      if (quote.kind === "directory") {
        const inserted = `${prefix}${formatDroppedDirectoryPath(quote.path)}${suffix}`;
        const nextText = source.slice(0, start) + inserted + source.slice(end);
        const caret = start + inserted.length;
        onEdit();
        draft.applyEditorDraft(nextText, draft.fileReferencesRef.current, caret, true);
        return;
      }
      const token = nextChipToken();
      const chip = createFileReference(quote.path, quote.name, sessionId, {
        kind: quote.isImage || isImageFilePath(quote.path) ? "image" : "file",
        mimeType: quote.mimeType,
        size: quote.size,
        localReference: quote.localReference,
        token,
      });
      const inserted = `${prefix}${token}${suffix}`;
      const nextText = source.slice(0, start) + inserted + source.slice(end);
      const nextRefs = [...draft.fileReferencesRef.current, chip];
      const caret = start + inserted.length;
      onEdit();
      draft.applyEditorDraft(nextText, nextRefs, caret, true);
      return;
    }

    const next = quote.kind === "text"
      ? createFileReference("", "Quote", sessionId, { kind: "quote", text: quote.text })
      : createFileReference(quote.path, quote.name, sessionId, { ...quote, quoted: true });
    onEdit();
    draft.setFileReferences(current => [...current, next]);
    // Menus and dialogs restore their trigger on close. Focus after that
    // cleanup, but never follow a stale request into a replacement draft.
    requestAnimationFrame(() => {
      const current = useAppStore.getState();
      if (!editor.isConnected || draft.ref.current !== editor || current.activeSessionId !== sessionId ||
          current.selectingSessionId || !draft.fileReferencesRef.current.some(item => item.id === next.id)) return;
      editor.focus({ preventScroll: true });
      setEditorCaret(editor, Math.min(draft.cursor, draft.readLiveDraft().length));
    });
  });
  useLayoutEffect(() => {
    if (sessionId && !blocked) return receiveChatQuotes(sessionId, accept);
  }, [blocked, sessionId]);

  const quotes = draft.activeFileReferences.filter(item => item.kind === "quote" || item.quoted);
  if (!quotes.length) return null;
  return (
    <div className="composer-quotes" data-testid="composer-quotes">
      {quotes.map(item => {
        const source = imagePreview.sources?.get(item.id);
        return (
          <div key={item.id} className="composer-quote" data-quote-kind={item.kind}>
            {item.kind === "quote" ? <QuoteText text={item.text ?? ""} /> : (
              <TooltipButton type="button" className="composer-quote-image" tooltip={item.name}
                onClick={() => imagePreview.open(item)}>
                {source?.src ? <img src={source.src} alt="" /> : <IconImage size={20} />}
                <span>{source?.status === "error" ? t("chat.imagePreview.error") : item.name}</span>
              </TooltipButton>
            )}
            <TooltipButton type="button" tooltip={t("chat.removeQuote")} disabled={blocked}
              className="composer-quote-remove" onClick={() => draft.removeReference(item.id)}>
              <IconClose size={14} />
            </TooltipButton>
          </div>
        );
      })}
    </div>
  );
}
