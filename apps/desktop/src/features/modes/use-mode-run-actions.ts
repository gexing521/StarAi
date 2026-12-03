import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  ModeControlAction,
  ModeResolveAction,
  ModeRun,
  ModeUpdateRequest,
} from "@pi-desktop/shared";
import { useAppStore } from "../../stores/app-store";
import { modesApi, type ModeRunControlResult } from "./modes-api";
import { applyRunUpdate, refreshModeRun } from "./modes-sync";
import {
  modeControlRequest,
  modeErrorMessage,
  modeResolveRequest,
} from "./mode-run-model";

/** Shared control/edit/confirmation state for both the intervention bar and toolbar chip. */
export function useModeRunActions(run: ModeRun) {
  const { t } = useTranslation();
  const showToast = useAppStore((state) => state.showToast);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [confirm, setConfirm] = useState<"stop" | "remove" | null>(null);
  const [editing, setEditing] = useState(false);

  // A new revision is a new decision point: an armed Stop does not carry over.
  useEffect(() => setConfirm(null), [run.revision]);

  const act = async (request: () => Promise<ModeRunControlResult>, after?: () => void) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const result = await request();
      applyRunUpdate(run.sessionId, result.run);
      after?.();
    } catch (error) {
      showToast(modeErrorMessage(t, error), { variant: "error" });
      void refreshModeRun(run.sessionId).catch(() => undefined);
    } finally {
      inFlight.current = false;
      setBusy(false);
      setConfirm(null);
    }
  };

  return {
    busy,
    confirm,
    setConfirm,
    editing,
    setEditing,
    control: (action: ModeControlAction) =>
      act(() => modesApi.controlRun(modeControlRequest(run, action))),
    resolve: (action: ModeResolveAction) =>
      act(() => modesApi.resolveRun(modeResolveRequest(run, action))),
    update: (request: ModeUpdateRequest) =>
      act(() => modesApi.updateRun(request), () => setEditing(false)),
  };
}
