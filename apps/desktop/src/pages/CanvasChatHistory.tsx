import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, History, MessageSquare, Pencil, Search, Trash2, X } from "lucide-react";
import { MAX_SESSION_TITLE_LENGTH, type SessionSummary } from "@pi-desktop/shared";
import { Button, Input, TooltipButton } from "../components/ui";
import { useBlockingOverlay } from "../lib/blocking-overlay";
import { formatUpdated, sessionTimestamp } from "../lib/project-archive";
import { isDefaultSessionTitle } from "../lib/session-title-utils";
import { useAppStore } from "../stores/app-store";
import { belongsToBoard, type Board } from "../stores/runtime/canvas-navigation";

type HistoryProps = {
  board: Board;
  rows: SessionSummary[];
  selected?: SessionSummary;
  disabled: boolean;
  choose: (id: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
};

export function CanvasChatHistory({ board, rows, selected, disabled, choose, remove }: HistoryProps) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [action, setAction] = useState<{ id: string; kind: "rename" | "delete" }>();
  const running = useAppStore(state => state.runningSessions);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const panelId = useId();
  const target = rows.find(row => row.id === action?.id);
  // Distinguish empty chats without persisting a title that would prevent automatic naming.
  const untitled = rows.filter(row => !row.messageCount && isDefaultSessionTitle(row.title))
    .sort((a, b) => String(a.createdAt ?? a.updatedAt).localeCompare(String(b.createdAt ?? b.updatedAt)));
  const names = new Map(untitled.map((row, index) =>
    [row.id, t("drama.board.newChat") + (untitled.length > 1 ? ` ${index + 1}` : "")]));
  const title = (row: SessionSummary) => names.get(row.id) || row.title || t("drama.board.newChat");
  const search = query.trim().toLocaleLowerCase();
  const filtered = search ? rows.filter(row => title(row).toLocaleLowerCase().includes(search)) : rows;
  const close = () => { setOpen(false); setQuery(""); trigger.current?.focus(); };

  useLayoutEffect(() => {
    if (!open || action) return;
    const outside = (event: Event) => {
      const node = event.target;
      if (node instanceof Node && !panel.current?.contains(node) && !trigger.current?.contains(node)) {
        setOpen(false);
        setQuery("");
      }
    };
    const blur = () => { setOpen(false); setQuery(""); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    panel.current?.focus({ preventScroll: true });
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    window.addEventListener("blur", blur);
    window.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("blur", blur);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open, action]);

  useLayoutEffect(() => {
    if (action && !target) {
      if (!selected) close();
      setAction(undefined);
    }
  }, [action, target, selected]);

  async function save(value: string) {
    const state = useAppStore.getState();
    if (!action || !target || disabled || state.isRunning || state.runningSessions[target.id] ||
      state.page !== "canvas" || state.canvasTarget !== board ||
      !state.sessions.some(row => row.id === target.id && belongsToBoard(row, board))) return;
    if (action.kind === "rename") {
      await state.renameSession(target.id, value);
      setQuery("");
    } else {
      await remove(target.id);
    }
    setAction(previous => previous === action ? undefined : previous);
  }

  return <div className="canvas-history-bar">
    <span className="canvas-chat-title" title={selected && title(selected)}>{selected && title(selected)}</span>
    <Button className="canvas-history-trigger" variant="ghost" size="sm" ref={trigger}
      aria-expanded={open} aria-controls={open ? panelId : undefined}
      onClick={() => open ? close() : setOpen(true)}>
      <History size={15} aria-hidden />{t("drama.board.history")}
    </Button>
    {open && <section ref={panel} tabIndex={-1} id={panelId} className="canvas-history-panel"
      aria-label={t("drama.board.history")}>
      <div className="canvas-history-heading">
        <strong>{t("drama.board.history")}</strong><span>{rows.length}</span>
        <TooltipButton className="icon-btn icon-btn-square" tooltip={t("common.close")} onClick={close}>
          <X size={15} aria-hidden />
        </TooltipButton>
      </div>
      {(rows.length > 6 || query) && <label className="canvas-history-search">
        <Search size={14} aria-hidden />
        <Input type="search" aria-label={t("drama.board.search")} placeholder={t("drama.board.search")}
          value={query} onChange={event => setQuery(event.target.value)} />
      </label>}
      <ul className="canvas-history-list">
        {filtered.map(row => {
          const current = row.id === selected?.id;
          const Icon = current ? Check : MessageSquare;
          const locked = disabled || !!running[row.id];
          return <li key={row.id} className="canvas-history-item" data-active={current}>
            <Button variant="ghost" className="canvas-chat-link" data-canvas-session={row.id}
              aria-current={current ? "true" : undefined} disabled={disabled}
              onClick={() => { close(); if (!current) void choose(row.id); }}>
              <Icon size={16} aria-hidden />
              <span><strong title={title(row)}>{title(row)}</strong>
                <time dateTime={row.updatedAt}>{formatUpdated(sessionTimestamp(row.updatedAt), i18n.language)}</time>
              </span>
            </Button>
            <TooltipButton className="icon-btn icon-btn-square canvas-rename-chat" tooltip={t("drama.board.renameChat")}
              ariaLabel={t("drama.board.renameChat") + " · " + title(row)} disabled={locked}
              onClick={() => setAction({ id: row.id, kind: "rename" })}><Pencil size={14} aria-hidden /></TooltipButton>
            <TooltipButton className="icon-btn icon-btn-square canvas-delete-chat" tooltip={t("drama.board.deleteChat")}
              ariaLabel={t("drama.board.deleteChat") + " · " + title(row)} disabled={locked}
              onClick={() => setAction({ id: row.id, kind: "delete" })}><Trash2 size={14} aria-hidden /></TooltipButton>
          </li>;
        })}
      </ul>
      {!filtered.length && <p role="status">{t("drama.board.noChats")}</p>}
    </section>}
    {action && target && <ChatDialog key={target.id} rename={action.kind === "rename"} title={title(target)}
      disabled={disabled || !!running[target.id]} close={() => setAction(undefined)} save={save} />}
  </div>;
}

function ChatDialog({ rename, title, disabled, close, save }: {
  rename: boolean; title: string; disabled: boolean; close: () => void; save: (title: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useBlockingOverlay();
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    input.current?.select();
    return () => element.close();
  }, []);
  const blocked = busy || disabled || (rename && !draft.trim());
  async function submit() {
    if (blocked) return;
    setBusy(true);
    setError(false);
    try { await save(draft.trim()); }
    catch { setError(true); }
    finally { setBusy(false); }
  }
  return <dialog className="dialog canvas-chat-dialog no-drag" ref={dialog} aria-labelledby="canvas-chat-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <h2 id="canvas-chat-title">{t(rename ? "drama.board.renameChat" : "drama.board.deleteChat")}</h2>
      {rename ? <>
        <Input ref={input} aria-label={t("drama.board.chatName")} value={draft} disabled={busy}
          onChange={event => setDraft(Array.from(event.target.value).slice(0, MAX_SESSION_TITLE_LENGTH).join(""))} />
        <p>{t("session.renameHint")}</p>
      </> : <p>{t("drama.board.deletePrompt", { title: title || t("drama.board.newChat") })}</p>}
      {error && <p role="alert">{t(rename ? "drama.board.renameFailed" : "drama.board.deleteFailed")}</p>}
      <footer>
        <Button type="button" disabled={busy} onClick={close}>{t("common.cancel")}</Button>
        <Button type="submit" variant="primary" className={rename ? undefined : "canvas-confirm-delete"} disabled={blocked}>
          {t(rename ? "session.renameSave" : "drama.board.deleteChat")}
        </Button>
      </footer>
    </form>
  </dialog>;
}
