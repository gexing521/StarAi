import { useEffect, useRef, type RefObject } from "react";

/**
 * Minimum dwell time for the particle-morphing startup splash (ms).
 * Every launch plays the full 5-second omnidirectional convergence into the
 * StarAI star; if bootstrap is still in flight past this mark, the formed star
 * transitions smoothly into a continuous waiting rotation.
 */
export const STARTUP_SPLASH_MIN_MS = 5_000;
const STARTUP_SPLASH_MIN_SEC = STARTUP_SPLASH_MIN_MS / 1_000;
const WAITING_SPIN_RAD_PER_SEC = 1.15;
const WAITING_SPIN_RAMP_SEC = 0.8;

type Rgb = { r: number; g: number; b: number };
type TipColor = Rgb & { angle: number };

const TIP_COLORS: readonly TipColor[] = [
  { angle: -Math.PI / 2, r: 0, g: 240, b: 255 },
  { angle: -Math.PI / 2 + (2 * Math.PI) / 5, r: 255, g: 196, b: 0 },
  { angle: -Math.PI / 2 + (4 * Math.PI) / 5, r: 255, g: 34, b: 149 },
  { angle: -Math.PI / 2 + (6 * Math.PI) / 5, r: 138, g: 61, b: 255 },
  { angle: -Math.PI / 2 + (8 * Math.PI) / 5, r: 0, g: 130, b: 255 },
];

type Particle = {
  targetAngle: number;
  targetDist: number;
  spawnAngle: number;
  spawnDist: number;
  vortexAngle: number;
  vortexDist: number;
  spinSpeed: number;
  size: number;
  delay: number;
  phase: number;
  color: Rgb;
  isEdge: boolean;
  px: number;
  py: number;
};

type AmbientStar = {
  rx: number;
  ry: number;
  r: number;
  phase: number;
  speed: number;
  color: Rgb;
};

type Orbiter = {
  angle: number;
  dist: number;
  speed: number;
  size: number;
  phase: number;
  color: Rgb;
};

/** Soft-rounded 5-pointed StarAI star polar radius normalized around ~1.0. */
export function starRadiusAt(theta: number): number {
  const a = theta + Math.PI / 2;
  return 0.72 + 0.255 * Math.cos(5 * a) + 0.032 * Math.cos(10 * a);
}

/** Multi-point aurora palette sampled to match the StarAI star icon. */
export function sampleStarColor(nx: number, ny: number): Rgb {
  const dist = Math.hypot(nx, ny);
  let wr = 0;
  let wg = 0;
  let wb = 0;
  let wsum = 0;
  for (const tip of TIP_COLORS) {
    const tx = Math.cos(tip.angle) * 0.92;
    const ty = Math.sin(tip.angle) * 0.92;
    const d = Math.hypot(nx - tx, ny - ty) + 0.22;
    const w = 1 / (d * d * d);
    wr += tip.r * w;
    wg += tip.g * w;
    wb += tip.b * w;
    wsum += w;
  }
  const r = wr / wsum;
  const g = wg / wsum;
  const b = wb / wsum;
  const core = Math.max(0, 1 - dist / 0.62);
  const lift = core * core * 0.48;
  return {
    r: Math.min(255, Math.round(r + (255 - r) * lift)),
    g: Math.min(255, Math.round(g + (226 - g) * lift)),
    b: Math.min(255, Math.round(b + (242 - b) * lift)),
  };
}

/**
 * Waiting rotation angle (radians). Stays 0 during the initial 5s formation
 * showcase, then smoothly accelerates from zero angular velocity once past 5s.
 */
export function waitingRotationAt(elapsedSec: number): number {
  if (elapsedSec <= STARTUP_SPLASH_MIN_SEC) return 0;
  const dt = elapsedSec - STARTUP_SPLASH_MIN_SEC;
  if (dt < WAITING_SPIN_RAMP_SEC) {
    return 0.5 * WAITING_SPIN_RAD_PER_SEC * ((dt * dt) / WAITING_SPIN_RAMP_SEC);
  }
  return (
    0.5 * WAITING_SPIN_RAD_PER_SEC * WAITING_SPIN_RAMP_SEC +
    WAITING_SPIN_RAD_PER_SEC * (dt - WAITING_SPIN_RAMP_SEC)
  );
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function easeOutCubic(t: number): number {
  return 1 - (1 - t) ** 3;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

function easeOutQuint(t: number): number {
  return 1 - (1 - t) ** 5;
}

function createScene(
  width: number,
  height: number,
  cx: number,
  cy: number,
  scale: number,
): { particles: Particle[]; ambientStars: AmbientStar[]; orbiters: Orbiter[] } {
  const particles: Particle[] = [];
  const ambientStars: AmbientStar[] = [];
  const orbiters: Orbiter[] = [];
  const maxEdge = Math.hypot(width, height) * 0.62;

  let seed = 20261128;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < 72; i += 1) {
    ambientStars.push({
      rx: rand(),
      ry: rand(),
      r: 0.7 + rand() * 1.4,
      phase: rand() * Math.PI * 2,
      speed: 0.8 + rand() * 1.6,
      color: TIP_COLORS[i % TIP_COLORS.length],
    });
  }

  const total = 460;
  for (let i = 0; i < total; i += 1) {
    const isEdge = i < 175;
    const theta = isEdge
      ? (i / 175) * Math.PI * 2 + (rand() - 0.5) * 0.015
      : rand() * Math.PI * 2;
    const frac = isEdge ? 0.93 + rand() * 0.07 : Math.sqrt(rand()) * 0.94;
    const rNorm = starRadiusAt(theta) * frac;
    const nx = Math.cos(theta) * rNorm;
    const ny = Math.sin(theta) * rNorm;

    const spawnAngle = rand() * Math.PI * 2;
    const spawnDist = maxEdge * (0.72 + rand() * 0.55);

    const arm = TIP_COLORS[i % TIP_COLORS.length];
    const vortexAngle = arm.angle + (rand() - 0.5) * 0.55;
    const vortexDist = scale * (1.2 + rand() * 2.1);

    particles.push({
      targetAngle: Math.atan2(ny, nx),
      targetDist: Math.hypot(nx, ny) * scale,
      spawnAngle,
      spawnDist,
      vortexAngle,
      vortexDist,
      spinSpeed: 2.1 + rand() * 1.1,
      size: isEdge ? 1.4 + rand() * 1.3 : 1.2 + rand() * 2.1,
      delay: rand() * 0.55,
      phase: rand() * Math.PI * 2,
      color: sampleStarColor(nx, ny),
      isEdge,
      px: cx + Math.cos(spawnAngle) * spawnDist,
      py: cy + Math.sin(spawnAngle) * spawnDist,
    });
  }

  for (let i = 0; i < 24; i += 1) {
    orbiters.push({
      angle: (i / 24) * Math.PI * 2,
      dist: scale * 1.18 + (i % 4) * 11 + rand() * 6,
      speed: (0.45 + rand() * 0.45) * (i % 3 === 0 ? -1 : 1),
      size: 1.1 + rand() * 1.5,
      phase: rand() * Math.PI * 2,
      color: TIP_COLORS[i % TIP_COLORS.length],
    });
  }

  return { particles, ambientStars, orbiters };
}

function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale: number,
  alpha: number,
  rotation: number,
  isDark: boolean,
): void {
  if (alpha <= 0.004) return;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotation);
  ctx.globalAlpha = alpha;

  const halo = ctx.createRadialGradient(0, 0, scale * 0.1, 0, 0, scale * 1.75);
  halo.addColorStop(0, isDark ? "rgba(168, 85, 247, 0.36)" : "rgba(168, 85, 247, 0.24)");
  halo.addColorStop(0.42, isDark ? "rgba(0, 212, 255, 0.18)" : "rgba(0, 180, 255, 0.12)");
  halo.addColorStop(0.75, isDark ? "rgba(255, 34, 149, 0.09)" : "rgba(255, 34, 149, 0.05)");
  halo.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, 0, scale * 1.75, 0, Math.PI * 2);
  ctx.fill();

  ctx.beginPath();
  const steps = 160;
  for (let i = 0; i <= steps; i += 1) {
    const theta = (i / steps) * Math.PI * 2;
    const r = starRadiusAt(theta) * scale;
    const x = Math.cos(theta) * r;
    const y = Math.sin(theta) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();

  ctx.save();
  ctx.clip();
  const base = ctx.createLinearGradient(-scale, -scale, scale, scale);
  base.addColorStop(0, "#00c8ff");
  base.addColorStop(0.45, "#a855f7");
  base.addColorStop(1, "#ff2a9d");
  ctx.fillStyle = base;
  ctx.fillRect(-scale * 1.2, -scale * 1.2, scale * 2.4, scale * 2.4);

  for (const tip of TIP_COLORS) {
    const tx = Math.cos(tip.angle) * scale * 0.85;
    const ty = Math.sin(tip.angle) * scale * 0.85;
    const g = ctx.createRadialGradient(tx, ty, 0, tx, ty, scale * 1.05);
    g.addColorStop(0, `rgba(${tip.r}, ${tip.g}, ${tip.b}, 0.94)`);
    g.addColorStop(0.55, `rgba(${tip.r}, ${tip.g}, ${tip.b}, 0.36)`);
    g.addColorStop(1, `rgba(${tip.r}, ${tip.g}, ${tip.b}, 0)`);
    ctx.fillStyle = g;
    ctx.fillRect(-scale * 1.2, -scale * 1.2, scale * 2.4, scale * 2.4);
  }

  const silk = ctx.createRadialGradient(scale * 0.04, -scale * 0.03, 0, 0, 0, scale * 0.68);
  silk.addColorStop(0, "rgba(255, 242, 249, 0.78)");
  silk.addColorStop(0.48, "rgba(255, 210, 234, 0.24)");
  silk.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = silk;
  ctx.fillRect(-scale * 1.2, -scale * 1.2, scale * 2.4, scale * 2.4);
  ctx.restore();

  ctx.strokeStyle = isDark ? "rgba(255, 255, 255, 0.34)" : "rgba(255, 255, 255, 0.72)";
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.restore();
}

function drawVortexRings(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale: number,
  elapsed: number,
  isDark: boolean,
): void {
  const fadeIn = clamp01((elapsed - 0.55) / 0.8);
  const fadeOut = 1 - clamp01((elapsed - 3.95) / 0.75);
  const strength = fadeIn * fadeOut;
  if (strength <= 0.005) return;

  const collapse = easeInOutCubic(clamp01((elapsed - 1.1) / 3.0));
  ctx.save();
  ctx.translate(cx, cy);
  if (isDark) ctx.globalCompositeOperation = "lighter";

  for (let ring = 0; ring < 3; ring += 1) {
    const radius = (scale * 2.45 - ring * 26) * (1 - collapse * 0.56);
    const rot = elapsed * (1.2 + ring * 0.45) * (ring % 2 === 0 ? 1 : -1);
    const col = TIP_COLORS[(ring * 2) % TIP_COLORS.length];
    ctx.save();
    ctx.rotate(rot);
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(18, radius), 0, Math.PI * 1.15);
    ctx.strokeStyle = `rgba(${col.r}, ${col.g}, ${col.b}, ${strength * (isDark ? 0.28 : 0.22)})`;
    ctx.lineWidth = 1.5;
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawShockwaves(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale: number,
  elapsed: number,
  isDark: boolean,
): void {
  const waves = [
    { start: 3.78, dur: 1.05, color: "0, 232, 255", maxScale: 2.35 },
    { start: 3.96, dur: 1.15, color: "236, 72, 153", maxScale: 2.75 },
  ];
  for (const w of waves) {
    if (elapsed < w.start || elapsed > w.start + w.dur) continue;
    const p = (elapsed - w.start) / w.dur;
    const r = scale * (0.55 + easeOutQuint(p) * w.maxScale);
    const alpha = (1 - p) * (1 - p) * (isDark ? 0.45 : 0.3);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(${w.color}, ${alpha})`;
    ctx.lineWidth = 2.0 * (1 - p * 0.6);
    ctx.stroke();
    ctx.restore();
  }
}

function drawWaitingHalo(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale: number,
  elapsed: number,
  isDark: boolean,
): void {
  if (elapsed <= STARTUP_SPLASH_MIN_SEC) return;
  const p = clamp01((elapsed - STARTUP_SPLASH_MIN_SEC) / 0.6);
  const spin = (elapsed - STARTUP_SPLASH_MIN_SEC) * 1.45;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(spin);
  ctx.globalAlpha = p;

  for (let i = 0; i < 2; i += 1) {
    ctx.save();
    ctx.rotate(i * Math.PI);
    const grad = ctx.createLinearGradient(-scale * 1.3, 0, scale * 1.3, 0);
    grad.addColorStop(0, "rgba(0, 238, 255, 0)");
    grad.addColorStop(0.5, isDark ? "rgba(192, 132, 252, 0.55)" : "rgba(124, 58, 237, 0.36)");
    grad.addColorStop(1, "rgba(255, 34, 149, 0)");
    ctx.beginPath();
    ctx.arc(0, 0, scale * 1.32, -0.35, 1.35);
    ctx.strokeStyle = grad;
    ctx.lineWidth = 1.8;
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

export function StartupSplashParticles({
  anchorRef,
  onFormed,
}: {
  anchorRef: RefObject<HTMLDivElement | null>;
  onFormed?: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const onFormedRef = useRef(onFormed);
  onFormedRef.current = onFormed;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = Math.max(1, canvas.clientWidth || window.innerWidth);
    let height = Math.max(1, canvas.clientHeight || window.innerHeight);
    let cx = width / 2;
    let cy = height / 2 - 36;
    const scale = 56;
    let isDark = document.documentElement.dataset.theme !== "light";

    const measure = () => {
      const rect = canvas.getBoundingClientRect();
      width = Math.max(1, rect.width || window.innerWidth);
      height = Math.max(1, rect.height || window.innerHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const anchor = anchorRef.current?.getBoundingClientRect();
      if (anchor && anchor.width > 0 && anchor.height > 0) {
        cx = anchor.left - rect.left + anchor.width / 2;
        cy = anchor.top - rect.top + anchor.height / 2;
      } else {
        cx = width / 2;
        cy = height / 2 - 36;
      }
    };

    measure();
    const scene = createScene(width, height, cx, cy, scale);
    const startTime = performance.now();
    let formedNotified = false;
    let rafId = 0;

    const themeObserver = new MutationObserver(() => {
      isDark = document.documentElement.dataset.theme !== "light";
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(canvas);
    window.addEventListener("resize", measure);

    const frame = (now: number) => {
      const elapsed = (now - startTime) / 1_000;
      ctx.clearRect(0, 0, width, height);

      if (!formedNotified && elapsed >= 3.55) {
        formedNotified = true;
        onFormedRef.current?.();
      }

      const starRotation = waitingRotationAt(elapsed);

      for (const s of scene.ambientStars) {
        const twinkle = 0.25 + 0.75 * Math.abs(Math.sin(elapsed * s.speed + s.phase));
        const a = twinkle * (isDark ? 0.42 : 0.24);
        ctx.beginPath();
        ctx.arc(s.rx * width, s.ry * height, s.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${s.color.r}, ${s.color.g}, ${s.color.b}, ${a})`;
        ctx.fill();
      }

      drawVortexRings(ctx, cx, cy, scale, elapsed, isDark);
      drawShockwaves(ctx, cx, cy, scale, elapsed, isDark);
      drawWaitingHalo(ctx, cx, cy, scale, elapsed, isDark);

      const solidProgress = clamp01((elapsed - 3.55) / 0.9);
      const breathe = elapsed > 4.2 ? 1 + Math.sin((elapsed - 4.2) * 2.6) * 0.024 : 1;
      const popScale = 0.92 + 0.08 * easeOutQuint(solidProgress);
      drawStar(ctx, cx, cy, scale * popScale * breathe, easeOutCubic(solidProgress), starRotation, isDark);

      const particleGlaze = 1 - clamp01((elapsed - 4.0) / 0.75) * 0.78;
      ctx.save();
      if (isDark) ctx.globalCompositeOperation = "lighter";

      for (const p of scene.particles) {
        const t = Math.max(0, elapsed - p.delay);
        const pInflux = easeOutCubic(clamp01(t / 1.35));
        const pForm = easeInOutCubic(clamp01((t - 0.95) / 2.65));

        const vortexSpin = t * p.spinSpeed * (1 - pForm * 0.85);
        const curVortexAngle = p.vortexAngle + vortexSpin;
        const curVortexDist = p.vortexDist * (1 - pForm * 0.45);

        const inAngle = p.spawnAngle + (curVortexAngle - p.spawnAngle) * pInflux;
        const inDist = p.spawnDist + (curVortexDist - p.spawnDist) * pInflux;
        const vx = cx + Math.cos(inAngle) * inDist;
        const vy = cy + Math.sin(inAngle) * inDist;

        const rotTargetAngle = p.targetAngle + starRotation;
        const tx = cx + Math.cos(rotTargetAngle) * p.targetDist * breathe;
        const ty = cy + Math.sin(rotTargetAngle) * p.targetDist * breathe;

        let x = vx + (tx - vx) * pForm;
        let y = vy + (ty - vy) * pForm;

        if (pForm >= 0.999) {
          const jitter = 0.65;
          x += Math.cos(elapsed * 2.8 + p.phase) * jitter;
          y += Math.sin(elapsed * 2.4 + p.phase) * jitter;
        }

        const entryAlpha = clamp01(t / 0.32);
        const alpha = entryAlpha * particleGlaze * (p.isEdge ? 0.95 : 0.82);

        if (pForm < 0.94 && t > 0.03) {
          const dx = x - p.px;
          const dy = y - p.py;
          const speed = Math.hypot(dx, dy);
          if (speed > 0.6 && speed < 80) {
            ctx.beginPath();
            ctx.moveTo(x - dx * 2.2, y - dy * 2.2);
            ctx.lineTo(x, y);
            ctx.strokeStyle = `rgba(${p.color.r}, ${p.color.g}, ${p.color.b}, ${alpha * 0.5})`;
            ctx.lineWidth = p.size * 0.85;
            ctx.lineCap = "round";
            ctx.stroke();
          }
        }

        ctx.beginPath();
        ctx.arc(x, y, p.size * (0.72 + 0.28 * pForm), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${p.color.r}, ${p.color.g}, ${p.color.b}, ${alpha})`;
        ctx.fill();

        p.px = x;
        p.py = y;
      }
      ctx.restore();

      if (elapsed > 3.65) {
        const orbAlpha = clamp01((elapsed - 3.65) / 0.6);
        const waitBoost = elapsed > STARTUP_SPLASH_MIN_SEC ? 1.55 : 1;
        for (const o of scene.orbiters) {
          const a = o.angle + elapsed * o.speed * waitBoost + starRotation * 0.65;
          const dist = o.dist + Math.sin(elapsed * 2.4 + o.phase) * 4;
          const x = cx + Math.cos(a) * dist;
          const y = cy + Math.sin(a) * dist;
          const twinkle = 0.35 + 0.65 * Math.abs(Math.sin(elapsed * 3.5 + o.phase));
          ctx.beginPath();
          ctx.arc(x, y, o.size, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(${o.color.r}, ${o.color.g}, ${o.color.b}, ${orbAlpha * twinkle * (isDark ? 0.85 : 0.65)})`;
          ctx.fill();
        }
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(rafId);
      themeObserver.disconnect();
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [anchorRef]);

  return <canvas ref={canvasRef} className="startup-splash-canvas" aria-hidden="true" />;
}
