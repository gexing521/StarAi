import { Pause, Pencil, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ModeRun } from "@pi-desktop/shared";
import { AnchoredMenu } from "../../components/settings/AnchoredMenu";
import { Button, TooltipButton } from "../../components/ui";
import { useModesStore } from "./modes-store";
import { modeDisplayLabel } from "./mode-picker-model";
import { ModeRunEditForm } from "./ModeRunEditForm";
import { ModeRunElapsed } from "./ModeRunElapsed";
import { useOpenModeRun } from "./ModeRunStatusBar";
import { useModeRunActions } from "./use-mode-run-actions";
import {
  MODE_RUN_STATE_LABEL_KEYS,
  modeRunControls,
  modeRunNeedsAttention,
  modeRunRounds,
  modeRunStateKey,
  shouldShowModeRunStage,
} from "./mode-run-model";
import "../../styles/modes.css";

/**
 * Quiet inline run chip rendered beside the Composer's mode picker during
 * routine active runs (`state === "running"`). Clicking opens a compact
 * anchored popover for pause, objective/budget edit, remove, and stop.
 */
export function ModeRunToolbarChip({
  sessionId,
  onCloseOtherMenus,
}: {
  sessionId?: string;
  onCloseOtherMenus?: () => void;
}) {
  const run = useOpenModeRun(sessionId);
  if (!run || modeRunNeedsAttention(run)) return null;
  return <ModeRunToolbarChipBody key={run.id} run={run} onCloseOtherMenus={onCloseOtherMenus} />;
}

function ModeRunToolbarChipBody({
  run,
  onCloseOtherMenus,
}: {
  run: ModeRun;
  onCloseOtherMenus?: () => void;
}) {
  const { t } = useTranslation();
  const catalog = useModesStore((state) => state.catalog);
  const [open, setOpen] = useState(false);
  const {
    busy,
    confirm,
    setConfirm,
    editing,
    setEditing,
    control,
    update,
  } = useModeRunActions(run);

  useEffect(() => {
    if (!open) {
      setConfirm(null);
      setEditing(false);
    }
  }, [open, setConfirm, setEditing]);

  const stateKey = modeRunStateKey(run);
  const controls = modeRunControls(run);
  const rounds = modeRunRounds(run);
  const label = modeDisplayLabel(t, run.modeId, catalog);
  const showStage = shouldShowModeRunStage(run);
  const stateLabel = t(MODE_RUN_STATE_LABEL_KEYS[stateKey]);
  const roundsLabel = t("modes.run.rounds", { completed: rounds.completed, max: rounds.max });
  const chipTooltip = `${label} · ${stateLabel} · ${roundsLabel}`;

  return (
    <AnchoredMenu
      className="mode-run-chip-wrap"
      open={open}
      onClose={() => setOpen(false)}
      menuClassName="mode-run-popover"
      label={t("modes.run.region")}
      role="dialog"
      align="start"
      side="top"
      initialFocus="none"
      trigger={(ref) => (
        <TooltipButton
          ref={ref}
          type="button"
          className={`icon-btn mode-run-chip${open ? " active" : ""}`}
          tooltip={chipTooltip}
          ariaLabel={chipTooltip}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-testid="mode-run-chip"
          onClick={() => {
            onCloseOtherMenus?.();
            setOpen((current) => !current);
          }}
        >
          <span className="mode-run-dot mode-run-dot-live" aria-hidden="true" />
          {showStage ? <span className="mode-run-chip-stage">{run.stageId}</span> : null}
          {rounds.completed > 0 ? (
            <span className="mode-run-chip-rounds">
              {rounds.completed}/{rounds.max}
            </span>
          ) : null}
          <ModeRunElapsed run={run} />
        </TooltipButton>
      )}
    >
      <div className="mode-run-popover-body" aria-busy={busy} data-testid="mode-run-popover">
        <div className="mode-run-popover-head">
          <div className="mode-run-popover-title">
            <span className="mode-run-dot mode-run-dot-live" aria-hidden="true" />
            <span className="mode-run-label">{label}</span>
            {showStage ? <span className="mode-run-stage">{run.stageId}</span> : null}
            <span className="mode-run-popover-state">{stateLabel}</span>
          </div>
          <span className="mode-run-metrics">
            <span className="mode-run-rounds">{roundsLabel}</span>
            <span className="mode-run-sep" aria-hidden="true">·</span>
            <ModeRunElapsed run={run} />
          </span>
        </div>

        {run.input.trim() && !editing ? (
          <p className="mode-run-popover-objective" title={run.input}>
            {run.input}
          </p>
        ) : null}

        {editing ? (
          <ModeRunEditForm
            run={run}
            busy={busy}
            onSave={(request) => void update(request)}
            onCancel={() => setEditing(false)}
          />
        ) : confirm ? (
          <div className="mode-run-popover-confirm">
            <span className="mode-run-confirm" role="alert">
              {t(confirm === "stop" ? "modes.run.stopConfirm" : "modes.run.removeConfirm")}
            </span>
            <div className="mode-run-popover-confirm-actions">
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>
                {t("modes.run.cancel")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                onClick={() => void control(confirm).then(() => setOpen(false))}
              >
                {t(confirm === "stop" ? "modes.run.stopConfirmAction" : "modes.run.removeConfirmAction")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="mode-run-popover-actions">
            {controls.pause ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void control("pause").then(() => setOpen(false))}
              >
                <Pause size={13} aria-hidden="true" />
                <span>{t("modes.run.pause")}</span>
              </Button>
            ) : null}
            {controls.edit ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(true)}>
                <Pencil size={13} aria-hidden="true" />
                <span>{t("modes.run.edit")}</span>
              </Button>
            ) : null}
            <div className="mode-run-popover-actions-end">
              {controls.remove ? (
                <TooltipButton
                  className="icon-btn icon-btn-square"
                  tooltip={t("modes.run.remove")}
                  disabled={busy}
                  onClick={() => setConfirm("remove")}
                >
                  <Trash2 size={13} aria-hidden="true" />
                </TooltipButton>
              ) : null}
              {controls.stop ? (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm("stop")}>
                  {t("modes.run.stop")}
                </Button>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </AnchoredMenu>
  );
}
