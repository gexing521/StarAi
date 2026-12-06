import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../lib/api";
import {
  IconWindowClose,
  IconWindowMaximize,
  IconWindowMinimize,
  IconWindowRestore,
} from "./icons";
import { TooltipButton } from "./ui";

/**
 * Renderer-drawn window controls for Windows/Linux (D-frameless chrome).
 *
 * macOS keeps native inset traffic lights; other platforms run a frameless
 * window, so minimize/maximize/close live here — Fluent-inspired glyph
 * controls pinned to the top-right of the 46px titlebar band. AppShell owns a
 * single control band outside the conversation and work-panel stacking contexts.
 */
export function WindowControls() {
  const { t } = useTranslation();
  const platform = window.piDesktop?.platform ?? "darwin";
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (platform === "darwin") return;
    let mounted = true;
    void api.windowControl("getState").then((state) => {
      if (mounted) setMaximized(state.maximized);
    }).catch(() => undefined);
    const unsubscribe = api.onWindowMaximized((e) =>
      setMaximized(e.maximized),
    );
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [platform]);

  // Expose Windows maximize and focus flags for the layered frameless shell
  // without altering `data-window-maximized` (reserved for macOS caption drag).
  useEffect(() => {
    if (platform !== "win32") return;
    const root = document.documentElement;
    root.dataset.winMaximized = maximized ? "true" : "false";
    return () => {
      delete root.dataset.winMaximized;
    };
  }, [platform, maximized]);

  useEffect(() => {
    if (platform !== "win32") return;
    const root = document.documentElement;
    const syncFocus = () => {
      root.dataset.winFocused = document.hasFocus() ? "true" : "false";
    };
    const onFocus = () => {
      root.dataset.winFocused = "true";
    };
    const onBlur = () => {
      root.dataset.winFocused = "false";
    };
    syncFocus();
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      delete root.dataset.winFocused;
    };
  }, [platform]);

  if (platform === "darwin") return null;

  return (
    <div
      className="window-controls no-drag"
    >
      <TooltipButton
        type="button"
        className="window-control-btn"
        tooltip={t("window.minimize", "Minimize")}
        ariaLabel={t("window.minimize", "Minimize")}
        onClick={() => void api.windowControl("minimize")}
      >
        <IconWindowMinimize size={12} aria-hidden />
      </TooltipButton>
      <TooltipButton
        type="button"
        className="window-control-btn"
        tooltip={
          maximized
            ? t("window.restore", "Restore")
            : t("window.maximize", "Maximize")
        }
        ariaLabel={
          maximized
            ? t("window.restore", "Restore")
            : t("window.maximize", "Maximize")
        }
        onClick={() =>
          void api.windowControl("toggleMaximize").then((r) =>
            setMaximized(r.maximized),
          )
        }
      >
        {maximized ? (
          <IconWindowRestore size={12} aria-hidden />
        ) : (
          <IconWindowMaximize size={12} aria-hidden />
        )}
      </TooltipButton>
      <TooltipButton
        type="button"
        className="window-control-btn window-control-close"
        tooltip={t("window.close", "Close")}
        ariaLabel={t("window.close", "Close")}
        onClick={() => void api.windowControl("close")}
      >
        <IconWindowClose size={12} aria-hidden />
      </TooltipButton>
    </div>
  );
}
