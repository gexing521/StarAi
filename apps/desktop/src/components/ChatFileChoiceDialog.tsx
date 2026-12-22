import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useModalDialog } from "../lib/use-modal-dialog";
import type { AppState } from "../stores/app-state";
import { useAppStore } from "../stores/app-store";
import { Button, OverlayBackdrop, portalOverlay } from "./ui";

type Request = NonNullable<AppState["chatFileChoice"]>;

function Choices({ request }: { request: Request }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const close = () => request.respond(null);
  useModalDialog(dialog, { onClose: close, initialFocusRef: cancel });
  return portalOverlay(
    <OverlayBackdrop className="overlay" role="presentation" onClick={close}>
      <div className="dialog chat-file-choice" ref={dialog} role="dialog" aria-modal="true"
        aria-labelledby="chat-file-choice-title" onClick={event => event.stopPropagation()}>
        <h2 id="chat-file-choice-title">{request.missing
          ? request.paths.length ? t("chat.fileMovedChoices") : t("chat.fileMovedMissing")
          : t(request.incomplete ? "chat.fileSearchIncomplete" : "chat.chooseFile")}</h2>
        <bdi>{request.ref}</bdi>
        {request.paths.length > 0 && <div className="chat-file-choices">
          {request.paths.map((path, index) => (
            <Button key={path} type="button" variant="ghost" onClick={() => request.respond(index)}>
              <bdi>{path}</bdi>
            </Button>
          ))}
        </div>}
        <div className="chat-file-choice-actions">
          <Button ref={cancel} type="button" variant="ghost" onClick={close}>{t("common.cancel")}</Button>
          {request.missing && <Button type="button" variant="ghost" onClick={() => request.respond("draft")}>
            {t("chat.draftFileSearch")}
          </Button>}
          {request.canExtend && <Button type="button" variant="primary" onClick={() => request.respond("extend")}>
            {t("chat.continueFileSearch")}
          </Button>}
        </div>
      </div>
    </OverlayBackdrop>,
  );
}

/** A delayed search must not leave a chooser in another conversation. */
export function ChatFileChoiceDialog() {
  const request = useAppStore(s => s.chatFileChoice);
  const sessionId = useAppStore(s => s.activeSessionId);
  const workspace = useAppStore(s => s.workspace?.path ?? null);
  const stale = request && (request.sessionId !== sessionId || request.workspace !== workspace);
  useEffect(() => { if (stale) request?.respond(null); }, [request, stale]);
  return request && !stale ? <Choices request={request} /> : null;
}
