import { Clapperboard } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import i18n from "i18next";
import { useTranslation } from "react-i18next";
import { Button } from "../components/ui";
import { useStudioPicker } from "../features/drama/StudioPicker";
import { api } from "../lib/api";
import { useAppStore } from "../stores/app-store";
import "./infinite-canvas.css";

const origin = "pi-canvas://workbench";

export function OpenEpisodeStudio() {
  const { t } = useTranslation();
  const picker = useStudioPicker();
  return <>
    <Button className="open-episode-studio no-drag" size="sm" variant="ghost" onClick={picker.show}>
      <Clapperboard size={15} aria-hidden />{t("panel.drama")}
    </Button>
    {picker.dialog}
  </>;
}

/** Preserve the workbench and its pending IndexedDB writes across destination changes. */
export function InfiniteCanvasPage({ visible }: { visible: boolean }) {
  const [opened, setOpened] = useState(visible);
  useEffect(() => { if (visible) setOpened(true); }, [visible]);
  if (!opened) return null;
  return <div className="route-page infinite-canvas" hidden={!visible} inert={!visible}>
    <Workbench />
  </div>;
}

function Workbench() {
  const { t } = useTranslation();
  const frame = useRef<HTMLIFrameElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    // A frame's load event also fires for missing files. Wait for the local app to render.
    const timeout = window.setTimeout(() => setStatus("error"), 20_000);
    const pending = new Set<() => void>();
    function ready(event: MessageEvent) {
      if (!frame.current || event.source !== frame.current.contentWindow || event.origin !== origin) return;
      if (event.data === "workbench-ready") {
        window.clearTimeout(timeout);
        setStatus("ready");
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
  }, [attempt]);
  return <>
    <iframe key={attempt} ref={frame} title={t("settings.sidebarModule.drama")} src={`${origin}/canvas`}
      sandbox="allow-scripts allow-same-origin allow-downloads" referrerPolicy="no-referrer"
      allow="clipboard-write" />
    {status !== "ready" && <div className="canvas-splash" role="status">
      {status === "loading" ? t("common.loading") : <>
        {t("drama.canvasLoadFailed")}
        <Button size="sm" onClick={() => { setStatus("loading"); setAttempt(n => n + 1); }}>{t("updates.retry")}</Button>
      </>}
    </div>}
  </>;
}
