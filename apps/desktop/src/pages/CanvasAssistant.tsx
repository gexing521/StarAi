import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpLeft, LayoutGrid, MessageSquarePlus, Scan, Sparkles, StickyNote } from "lucide-react";
import { CanvasChatHistory } from "./CanvasChatHistory";
import { Button } from "../components/ui";
import { api } from "../lib/api";
import { persistSessionAndSelect, useAppStore } from "../stores/app-store";
import { belongsToBoard, type Board } from "../stores/runtime/canvas-navigation";
import type { ReactNode } from "react";

function sessionsFor(board: Board, inventory = useAppStore.getState().sessions) {
  return inventory.filter(row => belongsToBoard(row, board))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

/** Never send the first message, adopt a home draft or copy another conversation's history. */
export function CanvasAssistant({ board, resumeId, pendingMedia, children }: {
  board: Board;
  resumeId?: string;
  pendingMedia: ReadonlySet<() => void>;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const active = useAppStore(state => state.activeSessionId);
  const connected = useAppStore(state => state.canvasConnectedId);
  const inventory = useAppStore(state => state.sessions);
  const running = useAppStore(state => state.isRunning || (!!active && !!state.runningSessions[active]));
  const [failed, setFailed] = useState(false);
  const [switching, setSwitching] = useState(false);
  const sequence = useRef(0);
  const rows = sessionsFor(board, inventory);
  const selected = rows.find(row => row.id === active);
  const ready = !!selected && connected === selected.id && !switching;

  const choose = useCallback(async (id?: string) => {
    const current = ++sequence.current;
    const live = () => sequence.current === current && useAppStore.getState().canvasTarget === board &&
      useAppStore.getState().page === "canvas";
    if (!live()) return;
    setFailed(false);
    setSwitching(true);
    useAppStore.setState({ canvasConnectedId: undefined });
    try {
      if (id) {
        if (!sessionsFor(board).some(row => row.id === id)) throw new Error("Wrong canvas");
        if (useAppStore.getState().activeSessionId !== id) {
          await useAppStore.getState().selectSession(id, { record: false });
        }
      } else {
        id = await persistSessionAndSelect({ projectPath: board.projectPath, canvasTarget: board,
          draftConfiguration: { mode: "agent" } }) ?? undefined;
      }
      if (!live()) return;
      if (!id || useAppStore.getState().activeSessionId !== id) throw new Error("Canvas session not selected");
    } catch {
      if (live()) setFailed(true);
    } finally {
      if (live()) setSwitching(false);
    }
  }, [board]);

  useLayoutEffect(() => {
    // Defer through the StrictMode mount rehearsal, before creating a durable row.
    let live = true;
    queueMicrotask(() => {
      if (!live) return;
      void choose(resumeId ?? sessionsFor(board)[0]?.id);
    });
    return () => { live = false; sequence.current++; };
  }, [board, choose, resumeId]);

  // Session forks also change the active owner. Bind only after selection has committed.
  const id = selected?.id;
  useLayoutEffect(() => {
    if (!id || switching || failed || !sequence.current) return;
    let live = true;
    const request = { entry: board.entry, canvasId: board.canvasId, sessionId: id };
    void api.workbenchBind(request).then(ok => {
      const state = useAppStore.getState();
      if (!live || state.page !== "canvas" || state.canvasTarget !== board || state.activeSessionId !== id) return;
      if (ok) useAppStore.setState({ canvasConnectedId: id });
      else setFailed(true);
    }).catch(() => { if (live) setFailed(true); });
    return () => {
      live = false;
      const state = useAppStore.getState();
      if (state.canvasConnectedId === id) useAppStore.setState({ canvasConnectedId: undefined });
      // A submitted job still needs its original editor after the chat stops.
      if (state.page !== "canvas" && (state.runningSessions[id] || pendingMedia.size)) return;
      void api.workbenchBind({ ...request, sessionId: null }).catch(console.error);
    };
  }, [board, id, switching, failed, pendingMedia]);

  async function removeChat(target: string) {
    const current = sequence.current;
    try {
      await useAppStore.getState().deleteSession(target);
    } finally {
      // The Host may have deleted the row even if the subsequent refresh failed.
      const next = useAppStore.getState();
      if (current === sequence.current && next.page === "canvas" && next.canvasTarget === board &&
        target === id && !next.activeSessionId && !next.sessions.some(row => row.id === target)) {
        await choose(sessionsFor(board)[0]?.id);
      }
    }
  }

  return <aside className="canvas-assistant" aria-label={t("drama.board.assistant")}>
    <header className="canvas-agent-header">
      <div className="canvas-agent-row">
        <strong><Sparkles size={15} aria-hidden />{t("drama.board.assistant")}</strong>
        <span role="status" className="canvas-status" data-connected={ready}>
          {t(failed ? "drama.board.offline" : ready ? "drama.board.connected" : "drama.board.connecting")}
        </span>
        <Button className="canvas-new-chat" variant="ghost" size="sm" disabled={!ready || running}
          onClick={() => void choose()}><MessageSquarePlus size={15} aria-hidden />{t("drama.board.newChat")}</Button>
      </div>
      {rows.length > 0 && <CanvasChatHistory board={board} rows={rows} selected={selected}
        disabled={running || switching} choose={choose} remove={removeChat} />}
    </header>
    {ready ? children : <div className="canvas-agent-wait" role="status">
      {failed ? <>{t("drama.board.failed")}<Button size="sm" onClick={() => void choose(id ?? sessionsFor(board)[0]?.id)}>
        {t("updates.retry")}</Button></> : t("drama.board.connecting")}
    </div>}
  </aside>;
}

export function CanvasStarter({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  return <div className="canvas-starter">
    <h2>{t("drama.board.start")}</h2>
    <p>{t("drama.board.hint")}</p>
    {([ [StickyNote, "ideas"], [LayoutGrid, "arrange"], [Scan, "selection"] ] as const).map(([Icon, key]) =>
      <Button key={key} variant="ghost" className="canvas-example" onClick={() => {
        if (useAppStore.getState().canvasConnectedId !== sessionId) return;
        useAppStore.setState({ composerPrefill: { sessionId, text: t(`drama.board.${key}Prompt`), fileReferences: [], appendMention: true } });
      }}><Icon size={16} aria-hidden />{t(`drama.board.${key}`)}<ArrowUpLeft size={14} aria-hidden /></Button>)}
  </div>;
}
