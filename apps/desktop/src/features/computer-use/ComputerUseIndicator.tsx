import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconMonitor } from "../../components/icons";
import { Button } from "../../components/ui";
import type { ComputerGrantView } from "@pi-desktop/shared";
import { useAppStore } from "../../stores/app-store";
import { computerUseApi } from "./computer-use-api";
import "../../styles/computer-use.css";

/**
 * The grant indicator: what the agent is operating, and how to stop it
 * (ADR 0342 §4, ADR 0344).
 *
 * There is nothing to choose here. The grant covers the desktop and is minted
 * by the host on the agent's first call, so this surface exists only to make
 * the capability visible while it is live and to end it: Stop revokes the grant
 * and aborts the turn that holds it, because revoking alone would let the same
 * turn immediately ask for another one.
 */
export function ComputerUseIndicator({
  sessionId,
  abort,
}: {
  sessionId: string | null;
  /** Aborts the active session's turn. Stop is not just a revoke. */
  abort: () => Promise<void>;
}) {
  const { t } = useTranslation();
  // Read the switch here rather than threading it through the composer: the
  // indicator is the only consumer, and an absent setting means disabled.
  const enabled = useAppStore((state) => state.settings?.computerUse?.enabled === true);
  const [grant, setGrant] = useState<ComputerGrantView | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => computerUseApi.onGrantChanged(setGrant), []);

  useEffect(() => {
    if (!enabled) {
      setGrant(null);
      return;
    }
    let cancelled = false;
    void computerUseApi
      .grant()
      .then((result) => {
        if (!cancelled) setGrant(result.grant);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const toggleTakeover = useCallback(async () => {
    if (!grant) return;
    setBusy(true);
    try {
      const res = await computerUseApi.setTakeoverPaused(!grant.paused);
      setGrant((prev) => (prev ? { ...prev, paused: res.paused } : prev));
    } catch {
      // Non-fatal: indicator stays synced with main-process grant events.
    } finally {
      setBusy(false);
    }
  }, [grant]);

  const stop = useCallback(async () => {
    setBusy(true);
    try {
      await computerUseApi.revokeGrant("user").catch(() => undefined);
      setGrant(null);
      // Only the turn the user is looking at: aborting someone else's session
      // from this button would stop work they never asked to stop.
      if (grant && sessionId && grant.sessionId === sessionId) await abort().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }, [abort, grant, sessionId]);

  if (!enabled || !grant || grant.state !== "active") return null;

  const targetLabel = grant.targetLabel.trim();
  const paused = grant.paused === true;

  return (
    <div className={`computer-use-indicator${paused ? " is-takeover" : ""}`} role="status">
      <div className="computer-use-indicator-main">
        <span className={`computer-use-indicator-dot${paused ? " is-paused" : ""}`} aria-hidden="true" />
        <IconMonitor size={14} className="computer-use-indicator-icon" aria-hidden="true" />
        <span className="computer-use-indicator-label">
          {paused ? t("computerUse.takeoverActive") : t("computerUse.operating")}
        </span>
        {targetLabel ? (
          <>
            <span className="computer-use-indicator-sep" aria-hidden="true">·</span>
            <span className="computer-use-indicator-target" title={targetLabel}>
              {targetLabel}
            </span>
          </>
        ) : null}
      </div>
      <div className="computer-use-indicator-actions">
        <Button
          size="sm"
          variant={paused ? "primary" : "secondary"}
          className="computer-use-indicator-takeover"
          data-testid="computer-use-takeover"
          onClick={() => void toggleTakeover()}
          disabled={busy}
        >
          {t(paused ? "computerUse.resumeControl" : "computerUse.takeover")}
        </Button>
        <Button
          size="sm"
          variant={paused ? "ghost" : "primary"}
          className="computer-use-indicator-stop"
          onClick={() => void stop()}
          disabled={busy}
        >
          {t("computerUse.stop")}
        </Button>
      </div>
    </div>
  );
}
