import { Clapperboard, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import i18n from "i18next";
import { useTranslation } from "react-i18next";
import type { WorkbenchView } from "@pi-desktop/shared";
import { Button, TooltipButton } from "../components/ui";
import { useStudioPicker } from "../features/drama/StudioPicker";
import { api } from "../lib/api";
import { isHomeDraftAdoption } from "../lib/composer-draft-cache";
import { sessionAllows } from "../lib/remote-session-safety";
import { useAppStore, type AppState } from "../stores/app-store";
import "./infinite-canvas.css";

const origin = "pi-canvas://workbench";

export function OpenEpisodeStudio() {
  const { t } = useTranslation();
  const picker = useStudioPicker();
  return <>
    <Button className="open-episode-studio no-drag" size="sm" variant="ghost" onClick={picker.show}>
      <Clapperboard size={15} aria-hidden />{t("panel.drama")}
    </Button>
    <TooltipButton className="title-nav-btn no-drag close-canvas" tooltip={t("common.close")} ariaLabel={t("common.close")}
      onClick={() => useAppStore.getState().setPage("chat")}><X size={16} aria-hidden /></TooltipButton>
    {picker.dialog}
  </>;
}

function scope(state: AppState): WorkbenchView | null {
  if (state.page !== "canvas") return null;
  const session = state.sessions.find(row => row.id === state.activeSessionId);
  const local = session && sessionAllows(session, "canUseLocalTools") && session.source !== "pi-native"
    && !session.projectPath?.startsWith("remote-project:");
  const projectPath = state.activeSessionId ? local ? session.projectPath : null : state.workspace?.path;
  const remote = projectPath?.startsWith("remote-project:");
  return { sessionId: local ? session.id : null, projectPath: remote ? null : projectPath ?? null,
    ...(!state.activeSessionId && !remote && { draft: true }) };
}

function sameOwner(a: WorkbenchView | null, b: WorkbenchView | null) {
  return a?.sessionId === b?.sessionId && a?.projectPath === b?.projectPath && a?.draft === b?.draft;
}

/** Keep the guest mounted for pending saves. Visibility, not focus, grants MCP access. */
export function InfiniteCanvasPage({ visible }: { visible: boolean }) {
  const { t } = useTranslation();
  const [attempt, retry] = useState(0);
  const [instance, setInstance] = useState<{ id: string; view: WorkbenchView }>();
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    let sequence = 0;
    let previous: ReturnType<typeof scope> = null;
    function update(state: AppState) {
      const view = scope(state);
      if (sameOwner(view, previous)) return;
      if (previous?.draft && view?.sessionId && view.projectPath === previous.projectPath && isHomeDraftAdoption(view.sessionId)) {
        view.adoptDraft = true;
      }
      previous = view;
      const current = ++sequence;
      if (view) {
        setFailed(false);
        setInstance(old => old && (sameOwner(old.view, view) || (view.adoptDraft && old.view.draft)) ? old : undefined);
      }
      void api.workbenchView(view).then(id => {
        if (sequence !== current || !view) return;
        if (id) setInstance({ id, view });
        else setFailed(true);
      }).catch(() => { if (sequence === current && view) setFailed(true); });
    }
    // Publish synchronously with a draft's first session creation, before its prompt IPC.
    const unsubscribe = useAppStore.subscribe(update);
    update(useAppStore.getState());
    return () => {
      sequence++;
      unsubscribe();
      if (previous) void api.workbenchView(null).catch(console.error);
    };
  }, [attempt]);
  useEffect(() => api.onWorkbenchStopped(id => {
    if (instance?.id === id) { setFailed(true); setInstance(undefined); }
  }), [instance]);
  if (!visible && !instance) return null;
  return <div className="route-page infinite-canvas" hidden={!visible} inert={!visible}>
    {instance && !failed ? <Workbench key={instance.id} entry={instance.id} onFailure={setFailed} /> :
      <div className="canvas-splash" role="status">
        {!failed ? t("common.loading") : <>
          {t("drama.canvasLoadFailed")}
          <Button size="sm" onClick={() => retry(n => n + 1)}>{t("updates.retry")}</Button>
        </>}
      </div>}
  </div>;
}

function Workbench({ entry, onFailure }: { entry: string; onFailure: (failed: boolean) => void }) {
  const { t } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  useLayoutEffect(() => {
    const timeout = window.setTimeout(() => onFailure(true), 20_000);
    const pending = new Set<() => void>();
    function ready(event: MessageEvent) {
      if (!frame.current || event.source !== frame.current.contentWindow || event.origin !== origin) return;
      if (event.data === "workbench-ready") {
        window.clearTimeout(timeout);
        setLoaded(true);
        return;
      }
      const [port] = event.ports;
      if (!port || event.data?.type !== "starai:generate") return;
      if (useAppStore.getState().page !== "canvas" || pending.size >= 4) {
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
    };
  }, [onFailure]);
  return <>
    <iframe ref={frame} name={entry} title={t("settings.sidebarModule.drama")} src={`${origin}/canvas?mode=new&entry=${entry}`}
      sandbox="allow-scripts allow-same-origin allow-downloads" referrerPolicy="no-referrer" allow="clipboard-write" />
    {!loaded && <div className="canvas-splash" role="status">{t("common.loading")}</div>}
  </>;
}
