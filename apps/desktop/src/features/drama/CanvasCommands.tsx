import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { STARAI_STUDIO_ASPECT_RATIOS } from "@pi-desktop/shared";
import { ArrowUp, AtSign, FileText, Paperclip, Pin, Sparkles, Square, Upload, X } from "lucide-react";
import { Button, Select, Textarea, TooltipButton } from "../../components/ui";
import { CardKindIcon } from "./CanvasInspector";
import { CanvasMentionMenu, useMentionOptions, type MentionOption } from "./CanvasMentionPicker";
import { extractCanvasTransfer, hasComposerFileDrag, pickCanvasImportToken } from "./canvas-transfer";
import type { ImageBoard } from "./image-board";
import type { Review } from "./canvas-queue";
import { useStudio } from "./studio-layout";

const LARGE_TEXT_PASTE_CHARS = 4000;

function Quote({ review }: { review: Review }) {
  const { t } = useTranslation();
  const { card, quote, referenceTitle, decide } = review;
  const price = (n: number) => `USD ${Number(n.toPrecision(12))}`;
  const rate = quote.unit === "second" ? t("drama.perSecond", { price: price(quote.price) }) : price(quote.price);
  return <section className="canvas-quote" aria-label={t("drama.confirm")}>
    <div className="canvas-quote-head">
      <strong>{card.title}</strong>
      <span className="canvas-quote-badge">{t(`drama.card.${card.kind}`)}</span>
    </div>
    <small>{[card.job?.model, quote.resolution, quote.seconds && `${quote.seconds}s`, quote.seconds && card.job?.ratio].filter(Boolean).join(" · ")}</small>
    {referenceTitle && <small className="canvas-quote-refs">{t("drama.references")} · {referenceTitle}</small>}
    <p>{card.job?.prompt}</p>
    <strong className="canvas-quote-total">{rate}{quote.unit === "second" && quote.seconds ? ` × ${quote.seconds} = ${price(quote.seconds * quote.price)}` : ""}</strong>
    <footer>
      <Button size="sm" variant="ghost" onClick={() => decide(false)}>{t("common.cancel")}</Button>
      <Button size="sm" variant="primary" onClick={() => decide(true)}>{t("drama.confirmSend")}</Button>
    </footer>
  </section>;
}

function ReplyContent({ text }: { text: string }) {
  return (
    <div className="canvas-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          img: ({ alt }) => <span>{alt ? `[${alt}]` : ""}</span>,
          a: ({ children }) => <span>{children}</span>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

function detectMentionTrigger(text: string, cursor: number): { start: number; query: string } | null {
  const prefix = text.slice(0, cursor);
  const match = /(?:^|\s)@([^\s@]{0,40})$/u.exec(prefix);
  if (!match) return null;
  const query = match[1] ?? "";
  return { start: cursor - query.length - 1, query };
}

export function CanvasCommands({ board }: { board: ImageBoard }) {
  const { t } = useTranslation();
  const studio = useStudio()!;
  const state = useStore(board.store);
  const { binding, models, show } = studio.choices;
  const working = state.nodes.find(n => n.status === "running" || n.status === "queued");
  const selectedNodes = state.nodes.filter(n => state.selection.includes(n.id));
  const selectedSummary = selectedNodes.map(n => n.title).join(" · ");

  const form = useRef<HTMLFormElement>(null);
  const history = useRef<HTMLDivElement>(null);
  const textareaEl = () => form.current?.querySelector("textarea") ?? null;

  const [dropping, setDropping] = useState(false);
  const [historyCursor, setHistoryCursor] = useState<number | null>(null);
  const [savedDraftBeforeHistory, setSavedDraftBeforeHistory] = useState("");
  const [mentionTrigger, setMentionTrigger] = useState<{ start: number; end: number; query: string } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);

  const inputDisabled = state.loading || !!state.error;
  const busy = inputDisabled || !!state.pending || !!state.importing;

  const mentionOptions = useMentionOptions(
    board.sessionId,
    !!mentionTrigger,
    state.nodes,
    state.selection,
    mentionTrigger?.query ?? "",
  );

  useEffect(() => {
    setMentionIndex(0);
  }, [mentionTrigger?.query, mentionOptions.length]);

  useEffect(() => {
    if (studio.focusRequest && studio.open) textareaEl()?.focus();
  }, [studio.focusRequest, studio.open]);

  useEffect(() => {
    if (history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [state.history, state.pending, state.review]);

  useLayoutEffect(() => {
    const el = textareaEl();
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(184, Math.max(58, el.scrollHeight))}px`;
  }, [state.draft]);

  const applyMentionOption = async (option: MentionOption) => {
    const currentDraft = state.draft;
    let nextDraft = currentDraft;
    if (mentionTrigger && mentionTrigger.end >= mentionTrigger.start) {
      nextDraft = `${currentDraft.slice(0, mentionTrigger.start)}${currentDraft.slice(mentionTrigger.end)}`.replace(/^\s+/, "");
    }
    setMentionTrigger(null);
    if (option.kind === "card") {
      const nextSelection = state.selection.includes(option.id)
        ? state.selection.filter(id => id !== option.id)
        : [...state.selection, option.id];
      board.update({ draft: nextDraft, selection: nextSelection });
      textareaEl()?.focus();
      return;
    }
    board.update({ draft: nextDraft });
    await board.importFiles({ projectFiles: [option.path] }, { target: "chat" });
    textareaEl()?.focus();
  };

  const handleAttachClick = async () => {
    if (busy) return;
    const token = await pickCanvasImportToken();
    if (token) {
      await board.importFiles({ token }, { target: "chat" });
      textareaEl()?.focus();
    }
  };

  const handleOpenMentionButton = () => {
    if (inputDisabled) return;
    if (mentionTrigger) {
      setMentionTrigger(null);
      return;
    }
    const el = textareaEl();
    const pos = el ? (el.selectionStart ?? state.draft.length) : state.draft.length;
    setMentionTrigger({ start: pos, end: pos, query: "" });
    el?.focus();
  };

  const handleDrop = async (event: DragEvent<HTMLElement>) => {
    if (!hasComposerFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    setDropping(false);
    if (busy) return;
    const transfer = await extractCanvasTransfer(event.dataTransfer);
    if (transfer) {
      await board.importFiles(transfer, { target: "chat" });
      textareaEl()?.focus();
    }
  };

  const handlePaste = async (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (busy) return;
    const hasFiles = hasComposerFileDrag(event.clipboardData);
    if (hasFiles) {
      const transfer = await extractCanvasTransfer(event.clipboardData);
      if (transfer) {
        event.preventDefault();
        await board.importFiles(transfer, { target: "chat" });
        return;
      }
    }
    const plain = event.clipboardData.getData("text/plain");
    if (plain && Array.from(plain).length >= LARGE_TEXT_PASTE_CHARS) {
      event.preventDefault();
      const bytes = new TextEncoder().encode(plain);
      await board.importFiles(
        { files: [{ name: `${t("drama.pastedScript")}.md`, mimeType: "text/markdown", data: bytes }] },
        { target: "chat" },
      );
    }
  };

  const starters = [
    t("drama.starterShots"),
    t("drama.starterCharacters"),
    t("drama.starterFrames"),
  ];

  const canSend = !busy && (!!state.draft.trim() || state.attachments.length > 0);

  return <section
    className="canvas-commands"
    aria-label={t("drama.creation")}
    data-dropping={dropping || undefined}
    onDragEnter={event => {
      if (!hasComposerFileDrag(event.dataTransfer)) return;
      event.preventDefault();
      if (!busy) setDropping(true);
    }}
    onDragOver={event => {
      if (!hasComposerFileDrag(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = busy ? "none" : "copy";
      if (!busy) setDropping(true);
    }}
    onDragLeave={event => {
      const next = event.relatedTarget;
      if (next instanceof Node && event.currentTarget.contains(next)) return;
      setDropping(false);
    }}
    onDrop={event => void handleDrop(event)}
  >
    {dropping && (
      <div className="canvas-chat-drop-overlay" aria-hidden>
        <Upload size={22} />
        <strong>{t("drama.dropToChat")}</strong>
        <small>{t("drama.dropFormats")}</small>
      </div>
    )}
    <div className="canvas-log" ref={history} role="log">
      <p className="canvas-rail-hint">{t("drama.railHint")}</p>
      {!state.history.length && !state.pending && !state.review && (
        <div className="canvas-starters">
          <small><Sparkles size={12} aria-hidden />{t("drama.quickTry")}</small>
          <div className="canvas-starter-list">
            {starters.map(prompt => (
              <Button
                key={prompt}
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  board.update({ draft: prompt });
                  textareaEl()?.focus();
                }}
              >
                {prompt}
              </Button>
            ))}
          </div>
        </div>
      )}
      {state.history.map(({ user, reply }, i) => (
        <div className="canvas-turn" key={i}>
          <p>{user}</p>
          <div><ReplyContent text={reply} /></div>
        </div>
      ))}
      {state.pending && (
        <div className="canvas-turn canvas-turn-pending">
          <p>{state.pending}</p>
          <small role="status">
            <span className="canvas-pulse-dot" aria-hidden />
            {state.stopping
              ? t("drama.stopping")
              : state.review
                ? t("drama.status.awaiting_confirmation")
                : working
                  ? `${t("drama.status.running")} · ${working.title}`
                  : t("drama.feedback.planning")}
          </small>
        </div>
      )}
      {state.review && <Quote review={state.review} />}
    </div>
    <form ref={form} onSubmit={event => {
      event.preventDefault();
      if (state.pending || state.loading || state.error || state.importing) return;
      if (!state.draft.trim() && state.attachments.length > 0) {
        board.update({ draft: t("drama.analyzeAttachment") });
      }
      if (!board.store.getState().draft.trim()) return;
      if (!binding) { show(); return; }
      setHistoryCursor(null);
      setMentionTrigger(null);
      void board.send(binding);
    }}>
      {mentionTrigger && (
        <CanvasMentionMenu
          options={mentionOptions}
          activeIndex={mentionIndex}
          onSelect={option => void applyMentionOption(option)}
        />
      )}
      {selectedSummary && (
        <Button
          size="sm"
          variant="ghost"
          className="canvas-clear-selection"
          title={selectedSummary}
          onClick={() => board.update({ selection: [] })}
          type="button"
        >
          <span>{selectedNodes.length > 1 ? t("drama.referencedCards", { n: selectedNodes.length }) : selectedSummary}</span>
          <X size={13} />
        </Button>
      )}
      {(selectedNodes.length > 1 || state.attachments.length > 0) && (
        <div className="canvas-ref-strip" aria-label={t("drama.references")}>
          {selectedNodes.length > 1 && selectedNodes.map(card => (
            <span className="canvas-ref-chip" key={card.id} data-kind={card.kind}>
              <CardKindIcon kind={card.kind} size={12} />
              <span title={card.title}>{card.title}</span>
              <TooltipButton
                type="button"
                tooltip={t("drama.removeRef")}
                ariaLabel={`${t("drama.removeRef")} ${card.title}`}
                onClick={() => board.update(s => ({ selection: s.selection.filter(id => id !== card.id) }))}
              >
                <X size={11} />
              </TooltipButton>
            </span>
          ))}
          {state.attachments.map(att => (
            <span className="canvas-ref-chip canvas-file-chip" key={att.id}>
              <FileText size={12} aria-hidden />
              <span title={att.name}>{att.name}{att.truncated ? " · …" : ""}</span>
              <TooltipButton
                type="button"
                tooltip={t("drama.pinToCanvas")}
                ariaLabel={t("drama.pinToCanvas")}
                disabled={busy}
                onClick={() => board.pinAttachmentToCanvas(att.id)}
              >
                <Pin size={11} />
              </TooltipButton>
              <TooltipButton
                type="button"
                tooltip={t("drama.removeRef")}
                ariaLabel={`${t("drama.removeRef")} ${att.name}`}
                onClick={() => board.removeAttachment(att.id)}
              >
                <X size={11} />
              </TooltipButton>
            </span>
          ))}
        </div>
      )}
      <Textarea
        rows={3}
        maxLength={8000}
        aria-label={t("drama.creation")}
        placeholder={t("drama.describe")}
        value={state.draft}
        onPaste={event => void handlePaste(event)}
        onChange={event => {
          const next = event.target.value;
          board.update({ draft: next });
          setHistoryCursor(null);
          const cursor = event.target.selectionStart ?? next.length;
          const found = detectMentionTrigger(next, cursor);
          setMentionTrigger(found ? { start: found.start, end: cursor, query: found.query } : null);
        }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (mentionTrigger) {
            if (e.key === "Escape") {
              e.preventDefault();
              setMentionTrigger(null);
              return;
            }
            if (e.key === "ArrowDown" && mentionOptions.length) {
              e.preventDefault();
              setMentionIndex(idx => (idx + 1) % mentionOptions.length);
              return;
            }
            if (e.key === "ArrowUp" && mentionOptions.length) {
              e.preventDefault();
              setMentionIndex(idx => (idx - 1 + mentionOptions.length) % mentionOptions.length);
              return;
            }
            if ((e.key === "Enter" || e.key === "Tab") && mentionOptions[mentionIndex]) {
              e.preventDefault();
              void applyMentionOption(mentionOptions[mentionIndex]!);
              return;
            }
          }
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (!e.repeat && !state.pending && !state.importing) form.current?.requestSubmit();
            return;
          }
          if (e.key === "ArrowUp" && !e.shiftKey && state.promptHistory.length > 0) {
            const el = e.currentTarget;
            if (!state.draft.includes("\n") || (el.selectionStart === 0 && el.selectionEnd === 0)) {
              e.preventDefault();
              const nextCursor = historyCursor === null
                ? state.promptHistory.length - 1
                : Math.max(0, historyCursor - 1);
              if (historyCursor === null) setSavedDraftBeforeHistory(state.draft);
              setHistoryCursor(nextCursor);
              board.update({ draft: state.promptHistory[nextCursor] ?? "" });
            }
          } else if (e.key === "ArrowDown" && !e.shiftKey && historyCursor !== null) {
            e.preventDefault();
            if (historyCursor + 1 < state.promptHistory.length) {
              const nextCursor = historyCursor + 1;
              setHistoryCursor(nextCursor);
              board.update({ draft: state.promptHistory[nextCursor] ?? "" });
            } else {
              setHistoryCursor(null);
              board.update({ draft: savedDraftBeforeHistory });
            }
          }
        }}
      />
      <div className="canvas-composer-controls">
        <div className="canvas-composer-tools">
          <TooltipButton
            type="button"
            tooltip={t("drama.attachFiles")}
            ariaLabel={t("drama.attachFiles")}
            disabled={busy}
            onClick={() => void handleAttachClick()}
          >
            <Paperclip size={14} />
          </TooltipButton>
          <TooltipButton
            type="button"
            tooltip={t("drama.mentionLabel")}
            ariaLabel={t("drama.mentionLabel")}
            disabled={inputDisabled}
            aria-expanded={!!mentionTrigger}
            onClick={handleOpenMentionButton}
          >
            <AtSign size={14} />
          </TooltipButton>
          <Button size="sm" type="button" variant="ghost" className="canvas-model-pill" title={models.modelId} onClick={show}>
            {models.modelId}
            {binding?.thinkingLevel && binding.thinkingLevel !== "off" && ` · ${binding.thinkingLevel}`}
          </Button>
        </div>
        <Select value={state.ratio} aria-label={t("drama.ratio")} onChange={e => board.update({ ratio: e.target.value })}>
          {STARAI_STUDIO_ASPECT_RATIOS.map(value => <option key={value}>{value}</option>)}
        </Select>
      </div>
      <footer>
        <small>
          {state.importing
            ? t("common.loading")
            : binding
              ? t("drama.charge")
              : t("drama.chooseModel", { id: models.modelId })}
        </small>
        {state.pending ? (
          <Button type="button" size="sm" disabled={state.stopping} onClick={board.stop}>
            <Square size={12} aria-hidden />
            {t("drama.stopQueue")}
          </Button>
        ) : (
          <Button type="submit" size="sm" variant="primary" disabled={!canSend}>
            <ArrowUp size={14} aria-hidden />
            {t("drama.submit")}
          </Button>
        )}
      </footer>
    </form>
  </section>;
}
