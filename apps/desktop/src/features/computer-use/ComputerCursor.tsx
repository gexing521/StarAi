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
        <svg viewBox="0 0 28 28" width="26" height="26" role="presentation" className="computer-cursor-svg">
          <defs>
            <linearGradient id="computer-cursor-fill" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#262830" />
              <stop offset="100%" stopColor="#0f1014" />
            </linearGradient>
          </defs>
          <path
            d="M5 3L5 20.2L9.4 16.2L12.4 22.7Q12.9 23.6 13.8 23.2L15 22.6Q15.9 22.2 15.4 21.3L12.5 15L18.5 15Z"
            fill="url(#computer-cursor-fill)"
            stroke="#ffffff"
            strokeWidth="1.75"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
      </span>
    </div>
  );
}
