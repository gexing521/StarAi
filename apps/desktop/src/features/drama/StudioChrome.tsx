import { useLayoutEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Film, MessagesSquare, X } from "lucide-react";
import { TooltipButton } from "../../components/ui";
import { useStudio } from "./studio-layout";
import "./studio-layout.css";

export function StudioToggle() {
  const { t } = useTranslation();
  const studio = useStudio();
  if (!studio) return null;
  const label = t(studio.open ? "drama.hideChat" : "drama.showChat");
  return <TooltipButton className="studio-toggle" tooltip={label} ariaLabel={label} aria-expanded={studio.open}
    disabled={studio.required} onClick={studio.toggle}><MessagesSquare size={16} /></TooltipButton>;
}

export function StudioDivider() {
  const { t } = useTranslation();
  const studio = useStudio();
  if (!studio?.open) return null;
  if (studio.narrow) return <TooltipButton className="studio-dismiss no-drag" tooltip={t("drama.hideChat")}
    ariaLabel={t("drama.hideChat")} disabled={studio.required} onClick={studio.toggle}><X size={16} /></TooltipButton>;
  return <div className="studio-resize no-drag" role="separator" tabIndex={0} aria-orientation="vertical"
    aria-label={t("drama.resizeChat")} aria-valuenow={studio.width} aria-valuemin={320} aria-valuemax={studio.max}
    onPointerDown={event => { if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId); }}
    onPointerMove={event => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) studio.resize(document.documentElement.clientWidth - event.clientX);
    }}
    onDoubleClick={() => studio.resize(360)}
    onKeyDown={event => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      studio.resize(studio.width + (event.key === "ArrowLeft" ? 16 : -16));
    }} />;
}

export function ShotChip({ editor }: { editor: RefObject<HTMLElement | null> }) {
  const { t } = useTranslation();
  const studio = useStudio();
  const shot = studio?.shot;
  const focus = studio?.focusRequest;
  const last = useRef(focus);
  useLayoutEffect(() => {
    if (focus && focus !== last.current && studio?.open && !studio.required) editor.current?.focus({ preventScroll: true });
    last.current = focus;
  }, [focus, editor, studio?.open, studio?.required]);
  if (!shot) return null;
  return <div className="studio-shot-chip" role="status">
    <Film size={14} aria-hidden /><span title={shot.label}>{shot.label}</span>
    <TooltipButton ariaLabel={t("drama.detach")} tooltip={t("drama.detach")} onClick={() => {
      shot.dismiss(); editor.current?.focus({ preventScroll: true });
    }}><X size={14} /></TooltipButton>
  </div>;
}
