import { useEffect, useRef, useState } from "react";
import type { ComputerCursorEvent, ComputerRect } from "@pi-desktop/shared";
import { computerUseApi } from "./computer-use-api";
import "../../styles/computer-cursor.css";

/**
 * The agent's drawn cursor (ADR 0342 §10).
 *
 * This surface renders in its own click-through window, so it can never take a
 * press away from the user. It owns no part of any action: it is told where an
 * action is about to land and shows it, which is the only way an accessibility
 * press — which moves no real pointer — becomes visible at all.
 *
 * Coordinates arrive in screen space; the window is positioned around the
 * target, so they are converted with the window's own screen origin.
 */

type Trail = { id: number; x: number; y: number; kind: "press" | "type" };

const PLANE_PATH =
  "M 6.25 5.00 L 28.97 13.92 Q 31.2 14.8 28.85 15.28 L 19.56 17.20 Q 17.6 17.6 17.20 19.56 L 15.28 28.85 Q 14.8 31.2 13.92 28.97 L 5.00 6.25 Q 4.2 4.2 6.25 5.00 Z";

const UPPER_WING_PATH =
  "M 6.25 5.00 L 28.97 13.92 Q 31.2 14.8 28.85 15.28 L 19.56 17.20 Q 18.2 17.48 17.6 17.6 L 5.1 5.1 Q 4.8 4.8 6.25 5.00 Z";

export function ComputerCursor() {
  const [origin, setOrigin] = useState<ComputerRect | null>(null);
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const [pressing, setPressing] = useState(false);
  const [trail, setTrail] = useState<Trail[]>([]);
  const nextId = useRef(1);
  const pressTimer = useRef<number | null>(null);

  useEffect(() => {
    const off = computerUseApi.onCursor((event: ComputerCursorEvent) => {
      if (event.kind === "show") {
        setOrigin(event.bounds);
        setPoint(null);
        setPressing(false);
        setTrail([]);
        return;
      }
      if (event.kind === "hide") {
        setPoint(null);
        setPressing(false);
        setTrail([]);
        return;
      }
      setPoint({ x: event.x, y: event.y });
      if (event.kind === "move") {
        return;
      }
      setPressing(true);
      if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
      pressTimer.current = window.setTimeout(() => {
        pressTimer.current = null;
        setPressing(false);
      }, 180);
      const id = nextId.current++;
      setTrail((current) => [
        ...current.slice(-3),
        { id, x: event.x, y: event.y, kind: event.kind === "type" ? "type" : "press" },
      ]);
      // The ripple is a hint that something happened, not state to keep.
      window.setTimeout(() => {
        setTrail((current) => current.filter((item) => item.id !== id));
      }, 600);
    });
    return () => {
      off();
      if (pressTimer.current !== null) {
        window.clearTimeout(pressTimer.current);
        pressTimer.current = null;
      }
    };
  }, []);

  if (!point) return null;
  // `window.screenX/Y` is the overlay window's own origin, which is how a
  // screen coordinate becomes a position inside this surface.
  const left = point.x - window.screenX;
  const top = point.y - window.screenY;
  const inside =
    left >= 0 && top >= 0 && left <= window.innerWidth && top <= window.innerHeight;
  if (!inside) return null;

  return (
    <div className="computer-cursor-surface" aria-hidden="true" data-grant={origin ? "active" : "idle"}>
      {trail.map((item) => (
        <span
          key={item.id}
          className={`computer-cursor-ripple computer-cursor-ripple-${item.kind}`}
          style={{ left: item.x - window.screenX, top: item.y - window.screenY }}
        />
      ))}
      <span
        className={`computer-cursor-pointer${pressing ? " is-pressing" : ""}`}
        style={{ left, top }}
      >
        <span className="computer-cursor-backdrop" />
        <svg viewBox="0 0 36 36" width="36" height="36" role="presentation" className="computer-cursor-svg">
          <defs>
            <linearGradient id="computer-cursor-body" x1="12%" y1="12%" x2="88%" y2="88%">
              <stop offset="0%" stopColor="rgba(99, 102, 241, 0.56)" />
              <stop offset="100%" stopColor="rgba(59, 130, 246, 0.68)" />
            </linearGradient>
            <linearGradient id="computer-cursor-wing" x1="15%" y1="10%" x2="85%" y2="65%">
              <stop offset="0%" stopColor="rgba(255, 255, 255, 0.44)" />
              <stop offset="100%" stopColor="rgba(255, 255, 255, 0.06)" />
            </linearGradient>
            <clipPath id="computer-cursor-clip">
              <path d={PLANE_PATH} />
            </clipPath>
            <filter id="computer-cursor-grain">
              <feTurbulence type="fractalNoise" baseFrequency="1.15" numOctaves="2" stitchTiles="stitch" />
              <feColorMatrix type="saturate" values="0" />
            </filter>
          </defs>
          <path d={PLANE_PATH} fill="none" stroke="rgba(30, 27, 75, 0.24)" strokeWidth="3.2" strokeLinejoin="round" />
          <path d={PLANE_PATH} fill="url(#computer-cursor-body)" />
          <path d={UPPER_WING_PATH} fill="url(#computer-cursor-wing)" />
          <rect
            x="0"
            y="0"
            width="36"
            height="36"
            filter="url(#computer-cursor-grain)"
            opacity="0.07"
            clipPath="url(#computer-cursor-clip)"
          />
          <line
            x1="6.4"
            y1="6.4"
            x2="17.5"
            y2="17.5"
            stroke="rgba(255, 255, 255, 0.34)"
            strokeWidth="0.95"
            strokeLinecap="round"
          />
          <path d={PLANE_PATH} fill="none" stroke="rgba(255, 255, 255, 0.92)" strokeWidth="1.35" strokeLinejoin="round" />
        </svg>
      </span>
    </div>
  );
}
