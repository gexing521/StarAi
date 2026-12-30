import { Clapperboard, PanelsTopLeft, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import i18n from "i18next";
import { useTranslation } from "react-i18next";
import { Button, TooltipButton } from "../components/ui";
import { useStudioPicker } from "../features/drama/StudioPicker";
import { api } from "../lib/api";
import { clearSessionPanes } from "../lib/session-panes";
import { useAppStore } from "../stores/app-store";
import { switchWorkPanelSession } from "../stores/slices/work-panel-slice";
import { CanvasAssistant } from "./CanvasAssistant";
import "./infinite-canvas.css";

const origin = "pi-canvas://workbench";

export function OpenEpisodeStudio() {
  const { t } = useTranslation();
  const picker = useStudioPicker();
  return <>
    <Button className="open-episode-studio no-drag" size="sm" variant="ghost" onClick={picker.show}>
      <Clapperboard size={15} aria-hidden />{t("panel.drama")}
    </Button>
    <TooltipButton className="title-nav-btn no-drag close-canvas" tooltip={t("drama.board.exit")} ariaLabel={t("drama.board.exit")}
      onClick={() => useAppStore.getState().setPage("chat")}><X size={16} aria-hidden /></TooltipButton>
    {picker.dialog}
  </>;
}

/** Library visits never adopt a chat. Only Main's verified editor event opens the assistant. */
export function InfiniteCanvasPage({ visible, children }: { visible: boolean; children: ReactNode }) {
  const { t } = useTranslation();
  const workspace = useAppStore(state => state.workspace);
  const projectPath = workspace?.remote || workspace?.path.startsWith("remote-project:") ? null : workspace?.path ?? null;
  const board = useAppStore(state => state.canvasTarget);
  const connected = useAppStore(state => state.canvasConnectedId);
  const previous = useRef<{ board: NonNullable<typeof board>; sessionId: string } | null>(null);
  const [pendingMedia] = useState(() => new Set<() => void>());
  const [resumeId, setResumeId] = useState<string>();
  useLayoutEffect(() => {
    if (visible && board && connected) previous.current = { board, sessionId: connected };
  }, [visible, board, connected]);
  const [attempt, retry] = useState(0);
  const [entry, setEntry] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [offline, setOffline] = useState(false);
  useLayoutEffect(() => {
    if (!visible) return;
    let live = true;
    let current: string | null = null;
    setFailed(false);
    setOffline(false);
    setResumeId(undefined);
    if (previous.current?.board.projectPath !== projectPath) {
      previous.current = null;
      setEntry(undefined);
    }
    const reset = (canvasId: string | null) => {
      if (!live || useAppStore.getState().page !== "canvas") return;
      const id = current;
      useAppStore.setState(state => ({
        ...switchWorkPanelSession(state, undefined), ...clearSessionPanes(),
        activeSessionId: undefined, selectingSessionId: undefined, messages: [], isRunning: false,
        canvasTarget: canvasId && id ? { entry: id, canvasId, projectPath } : undefined,
        canvasConnectedId: undefined,
      }));
    };
    reset(null);
    const stop = api.onWorkbenchStopped(id => {
      if (id === current) { reset(null); setFailed(true); }
    });
    const changed = api.onWorkbenchTarget(target => {
      if (target.entry !== current) return;
      previous.current = null;
      setResumeId(undefined);
      setOffline(target.disconnected);
      reset(target.canvasId);
    });
    void api.workbenchView({ projectPath }).then(id => {
      if (!live) return;
      current = id;
      if (!id) { setFailed(true); return; }
      // Only Main can return the same mount. Replacing its iframe would
      // disconnect the running turn, including any delayed media submission.
      const saved = previous.current;
      if (saved?.board.entry === id && saved.board.projectPath === projectPath) {
        setResumeId(saved.sessionId);
        reset(saved.board.canvasId);
      } else {
        previous.current = null;
      }
      setEntry(id);
    }).catch(() => { if (live) setFailed(true); });
    return () => {
      live = false;
      changed();
      stop();
      void api.workbenchView(null).catch(console.error);
    };
  }, [visible, projectPath, attempt]);
  if (!visible && !entry) return null;
  return <div className="route-page infinite-canvas" hidden={!visible} inert={!visible}>
    {entry && !failed ? <>
      <div className="canvas-stage">
        {visible && !board && <div className="canvas-library-guide" role="status">
          <PanelsTopLeft size={16} aria-hidden />
          {offline ? <>{t("drama.board.offline")}<Button size="sm" onClick={() => retry(n => n + 1)}>{t("updates.retry")}</Button></>
            : t("drama.board.library")}
        </div>}
        <Workbench key={entry} entry={entry} pending={pendingMedia} onFailure={setFailed} />
      </div>
      {visible && board?.entry === entry && (
        <CanvasAssistant key={board.canvasId} board={board} resumeId={resumeId} pendingMedia={pendingMedia}>
          {children}
        </CanvasAssistant>
      )}
    </> : <div className="canvas-splash" role="status">
      {!failed ? t("common.loading") : <>
        {t("drama.canvasLoadFailed")}
        <Button size="sm" onClick={() => retry(n => n + 1)}>{t("updates.retry")}</Button>
      </>}
    </div>}
  </div>;
}

function Workbench({ entry, pending, onFailure }: {
  entry: string;
  pending: Set<() => void>;
  onFailure: (failed: boolean) => void;
}) {
  const { t } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  useLayoutEffect(() => {
    const timeout = window.setTimeout(() => onFailure(true), 20_000);
    function ready(event: MessageEvent) {
      if (!frame.current || event.source !== frame.current.contentWindow || event.origin !== origin) return;
      if (event.data === "workbench-ready") {
        window.clearTimeout(timeout);
        setLoaded(true);
        return;
      }
      if (event.data?.type === "starai:settled" && typeof event.data.id === "string") {
        void api.workbenchSettled(event.data.id).catch(console.error);
        return;
      }
      const [port] = event.ports;
      if (!port || event.data?.type !== "starai:generate") return;
      // Only Agent requests carry a run receipt. Main validates its board,
      // turn, node and one-use slot before allowing any background submission.
      if ((useAppStore.getState().page !== "canvas" && !event.data.payload?.desktopRun) || pending.size >= 4) {
        port.postMessage({ error: i18n.t("drama.unavailable") });
        port.close();
        return;
      }
      const id = crypto.randomUUID();
      const cancel = () => { void api.workbenchCancel(id).catch(console.error); };
      pending.add(cancel);
      port.onmessage = message => { if (message.data === "cancel") cancel(); };
      void api.workbenchGenerate(id, event.data.payload).then(
        result => port.postMessage({ result }),
        error => port.postMessage({ error: error instanceof Error ? error.message : i18n.t("drama.unavailable") }),
      ).finally(() => { pending.delete(cancel); port.close(); });
    }
    window.addEventListener("message", ready);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("message", ready);
      pending.forEach(cancel => cancel());
      pending.clear();
    };
  }, [onFailure, pending]);
  return <>
    <iframe ref={frame} name={entry} title={t("settings.sidebarModule.drama")} src={`${origin}/canvas?entry=${entry}`}
      sandbox="allow-scripts allow-same-origin allow-downloads" referrerPolicy="no-referrer" allow="clipboard-write" />
    {!loaded && <div className="canvas-splash" role="status">{t("common.loading")}</div>}
  </>;
}
