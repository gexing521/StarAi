import type { CSSProperties, ReactNode, SVGProps } from "react";
import type { LucideProps } from "lucide-react";

export type StarIconProps = LucideProps & SVGProps<SVGSVGElement>;

/**
 * Scale pixel icon sizes by `--font-scale` so bespoke StarAI icons track the
 * Appearance typography scale identically to Lucide glyphs (D343).
 */
export function scaledIconBox(size: StarIconProps["size"] = 16): string {
  if (typeof size === "number" && Number.isFinite(size)) {
    return `calc(${size}px * var(--font-scale))`;
  }
  if (typeof size === "string" && size.trim()) {
    const value = size.trim();
    return /[a-z%]+$/i.test(value)
      ? `calc(${value} * var(--font-scale))`
      : `calc(${value}px * var(--font-scale))`;
  }
  return "calc(16px * var(--font-scale))";
}

export function withScaledIconStyle(
  size: StarIconProps["size"],
  style?: CSSProperties,
): CSSProperties {
  const box = scaledIconBox(size);
  return { width: box, height: box, ...style };
}

type SvgShellProps = StarIconProps & {
  viewBox?: string;
  defaultStrokeWidth?: number;
  children: ReactNode;
};

/**
 * Shared StarAI vector canvas: soft rounded caps/joins, harmonious 1.65 optical
 * weight, and font-scale-aware sizing.
 */
function StarSvg({
  size = 16,
  strokeWidth,
  defaultStrokeWidth = 1.65,
  viewBox = "0 0 24 24",
  style,
  children,
  ...rest
}: SvgShellProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={viewBox}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth ?? defaultStrokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
      style={withScaledIconStyle(size, style)}
    >
      {children}
    </svg>
  );
}

/* ============================================================================
 * Native-grade Windows 11 / Linux frameless caption glyphs (12x12 pixel grid)
 * ========================================================================== */

export function StarWindowMinimize({ size = 12, ...props }: StarIconProps) {
  return (
    <StarSvg size={size} viewBox="0 0 12 12" defaultStrokeWidth={1.1} {...props}>
      <path d="M2 6.25h8" />
    </StarSvg>
  );
}

export function StarWindowMaximize({ size = 12, ...props }: StarIconProps) {
  return (
    <StarSvg size={size} viewBox="0 0 12 12" defaultStrokeWidth={1.1} {...props}>
      <rect x="2" y="2" width="8" height="8" rx="1.8" />
    </StarSvg>
  );
}

export function StarWindowRestore({ size = 12, ...props }: StarIconProps) {
  return (
    <StarSvg size={size} viewBox="0 0 12 12" defaultStrokeWidth={1.1} {...props}>
      <rect x="2" y="3.75" width="6.25" height="6.25" rx="1.4" />
      <path d="M4.1 3.75V3.1c0-.72.58-1.3 1.3-1.3h3.4c.72 0 1.3.58 1.3 1.3v3.4c0 .72-.58 1.3-1.3 1.3h-.55" />
    </StarSvg>
  );
}

export function StarWindowClose({ size = 12, ...props }: StarIconProps) {
  return (
    <StarSvg size={size} viewBox="0 0 12 12" defaultStrokeWidth={1.15} {...props}>
      <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
    </StarSvg>
  );
}

/* ============================================================================
 * Core Shell, Chrome & Navigation (subtle layered duotone depth)
 * ========================================================================== */

/** New task: sculpted squircle canvas with crisp compose stylus. */
export function StarNewSession(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <rect
        x="4"
        y="4.25"
        width="15.75"
        height="15.75"
        rx="3.25"
        fill="currentColor"
        fillOpacity="0.08"
        stroke="none"
      />
      <path d="M12.5 4.25H7.25A3.25 3.25 0 0 0 4 7.5v9.25A3.25 3.25 0 0 0 7.25 20h9.25a3.25 3.25 0 0 0 3.25-3.25V11.5" />
      <path
        d="M16.6 3.7a1.85 1.85 0 0 1 2.62 2.62l-6.6 6.6-3.15.68.68-3.15 6.45-6.75Z"
        fill="currentColor"
        fillOpacity="0.18"
      />
    </StarSvg>
  );
}

export function StarSidebar(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <rect x="3" y="4" width="18" height="16" rx="3.5" />
      <path
        d="M6.5 4H9v16H6.5A3.5 3.5 0 0 1 3 16.5v-9A3.5 3.5 0 0 1 6.5 4Z"
        fill="currentColor"
        fillOpacity="0.15"
        stroke="none"
      />
      <path d="M9.25 4.2v15.6" />
      <path d="M5.75 8.5h1.2M5.75 11.75h1.2" />
    </StarSvg>
  );
}

export function StarPanel(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <rect x="3" y="4" width="18" height="16" rx="3.5" />
      <path
        d="M15 4h2.5A3.5 3.5 0 0 1 21 7.5v9a3.5 3.5 0 0 1-3.5 3.5H15V4Z"
        fill="currentColor"
        fillOpacity="0.12"
        stroke="none"
      />
      <path d="M14.75 4.2v15.6" />
    </StarSvg>
  );
}

export function StarPanelOpen(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <rect x="3" y="4" width="18" height="16" rx="3.5" />
      <path
        d="M14.75 4h2.75A3.5 3.5 0 0 1 21 7.5v9a3.5 3.5 0 0 1-3.5 3.5h-2.75V4Z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="none"
      />
      <path d="M14.75 4.2v15.6" />
      <path d="M8.75 9.75 11 12l-2.25 2.25" />
    </StarSvg>
  );
}

export function StarPanelMaximize(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path d="M14.5 4.5h5v5" />
      <path d="M9.5 19.5h-5v-5" />
      <path d="M19.25 4.75 13.75 10.25" />
      <path d="M4.75 19.25 10.25 13.75" />
    </StarSvg>
  );
}

export function StarPanelRestore(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path d="M14 10V5m0 5h5" />
      <path d="M10 14v5m0-5H5" />
      <path d="M19.5 4.5 14 10" />
      <path d="M4.5 19.5 10 14" />
    </StarSvg>
  );
}

export function StarClock(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <circle cx="12" cy="12" r="8.5" fill="currentColor" fillOpacity="0.10" />
      <path d="M12 7.5v4.65l3.1 1.85" />
    </StarSvg>
  );
}

/** Modular puzzle-block glyph for the plugin marketplace and extensions. */
export function StarPlug(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <rect x="4" y="4" width="7" height="7" rx="2.2" fill="currentColor" fillOpacity="0.14" />
      <rect x="13" y="4" width="7" height="7" rx="2.2" />
      <rect x="4" y="13" width="7" height="7" rx="2.2" />
      <rect x="13" y="13" width="7" height="7" rx="3.5" fill="currentColor" fillOpacity="0.14" />
    </StarSvg>
  );
}

/** Sculpted 6-lobe precision settings dial (C1-smooth, clean at 14–16px). */
export function StarSettings(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path
        d="M8.8 6.45Q9.98 5.77 10.39 4.6Q10.8 3.43 12 3.43Q13.2 3.43 13.61 4.6Q14.02 5.77 15.2 6.45Q16.38 7.13 17.6 6.9Q18.82 6.67 19.42 7.72Q20.02 8.76 19.21 9.7Q18.41 10.64 18.41 12Q18.41 13.36 19.21 14.3Q20.02 15.24 19.42 16.28Q18.82 17.33 17.6 17.1Q16.38 16.87 15.2 17.55Q14.02 18.23 13.61 19.4Q13.2 20.57 12 20.57Q10.8 20.57 10.39 19.4Q9.98 18.23 8.8 17.55Q7.62 16.87 6.4 17.1Q5.18 17.33 4.58 16.28Q3.98 15.24 4.79 14.3Q5.59 13.36 5.59 12Q5.59 10.64 4.79 9.7Q3.98 8.76 4.58 7.72Q5.18 6.67 6.4 6.9Q7.62 7.13 8.8 6.45Z"
        fill="currentColor"
        fillOpacity="0.10"
      />
      <circle cx="12" cy="12" r="2.85" />
    </StarSvg>
  );
}

export function StarSearch(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <circle cx="10.75" cy="10.75" r="6.75" fill="currentColor" fillOpacity="0.09" />
      <path d="m15.85 15.85 4.15 4.15" />
    </StarSvg>
  );
}

export function StarBell(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path
        d="M6.5 10.25a5.5 5.5 0 0 1 11 0c0 3.7 1.25 5.25 2 6.1a.85.85 0 0 1-.64 1.4H5.14a.85.85 0 0 1-.64-1.4c.75-.85 2-2.4 2-6.1Z"
        fill="currentColor"
        fillOpacity="0.11"
      />
      <path d="M9.75 19.75a2.4 2.4 0 0 0 4.5 0" />
    </StarSvg>
  );
}

/* ============================================================================
 * Folders, Projects & StarAI Signature Star
 * ========================================================================== */

export function StarFolder(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path
        d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3.35c.72 0 1.4.34 1.83.92l.72.96c.35.47.9.74 1.48.74H18a2.5 2.5 0 0 1 2.5 2.5v6.88a2.5 2.5 0 0 1-2.5 2.5H6a2.5 2.5 0 0 1-2.5-2.5V7.5Z"
        fill="currentColor"
        fillOpacity="0.11"
      />
    </StarSvg>
  );
}

export function StarFolderOpen(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path d="M3.5 17.25V7.5A2.5 2.5 0 0 1 6 5h3.25c.7 0 1.36.33 1.78.89l.68.91c.34.45.88.72 1.45.72H17.5A2.5 2.5 0 0 1 20 10v1" />
      <path
        d="M3.6 17.75 5.3 12a2 2 0 0 1 1.92-1.45h12.2a1.75 1.75 0 0 1 1.68 2.24l-1.42 4.82a2.25 2.25 0 0 1-2.16 1.64H5.35a1.85 1.85 0 0 1-1.75-1.5Z"
        fill="currentColor"
        fillOpacity="0.14"
      />
    </StarSvg>
  );
}

export function StarNewProject(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path
        d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3.35c.72 0 1.4.34 1.83.92l.72.96c.35.47.9.74 1.48.74H18a2.5 2.5 0 0 1 2.5 2.5v6.88a2.5 2.5 0 0 1-2.5 2.5H6a2.5 2.5 0 0 1-2.5-2.5V7.5Z"
        fill="currentColor"
        fillOpacity="0.11"
      />
      <path d="M12 10.75v5M9.5 13.25h5" />
    </StarSvg>
  );
}

/** StarAI signature soft-rounded 5-point star (honors explicit `fill` prop). */
export function StarMark({ fill, ...props }: StarIconProps) {
  const solid = fill !== undefined && fill !== "none";
  return (
    <StarSvg {...props}>
      <path
        d="M10.72 4.02c.5-1.08 2.06-1.08 2.56 0l1.82 3.88c.2.43.6.73 1.07.8l4.23.6c1.17.16 1.64 1.6.79 2.42l-3.09 2.97c-.34.33-.5.8-.42 1.27l.75 4.21c.21 1.17-1.02 2.06-2.07 1.5l-3.75-2c-.42-.22-.92-.22-1.34 0l-3.75 2c-1.05.56-2.28-.33-2.07-1.5l.75-4.21a1.4 1.4 0 0 0-.42-1.27L2.7 11.72c-.85-.82-.38-2.26.79-2.42l4.23-.6c.47-.07.87-.37 1.07-.8l1.93-3.88Z"
        fill={solid ? fill : "currentColor"}
        fillOpacity={solid ? 1 : 0.12}
      />
    </StarSvg>
  );
}

export function StarPin({ fill, ...props }: StarIconProps) {
  const solid = fill !== undefined && fill !== "none";
  return (
    <StarSvg {...props}>
      <path
        d="M14.7 4.3a1.5 1.5 0 0 1 2.12 0l2.88 2.88a1.5 1.5 0 0 1 0 2.12l-2.95 2.95-.55 3.1a1 1 0 0 1-1.69.53L8.12 9.5a1 1 0 0 1 .53-1.69l3.1-.55 2.95-2.96Z"
        fill={solid ? fill : "currentColor"}
        fillOpacity={solid ? 1 : 0.12}
      />
      <path d="M10.2 13.8 4.5 19.5" />
    </StarSvg>
  );
}

export function StarFileText(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path
        d="M7 3.5h6.5L19 9v9a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 18V6A2.5 2.5 0 0 1 7 3.5Z"
        fill="currentColor"
        fillOpacity="0.09"
      />
      <path d="M13.25 3.75V8a1.25 1.25 0 0 0 1.25 1.25h4.25" />
      <path d="M8.75 13h6.5M8.75 16.25h4.5" />
    </StarSvg>
  );
}

/* ============================================================================
 * AI, Modes & Composer
 * ========================================================================== */

/** Constellation four-point astroid cluster matching StarAI's visual identity. */
export function StarSparkles(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path
        d="M11 3.75c.6 3.75 2.5 5.65 6.25 6.25-3.75.6-5.65 2.5-6.25 6.25-.6-3.75-2.5-5.65-6.25-6.25 3.75-.6 5.65-2.5 6.25-6.25Z"
        fill="currentColor"
        fillOpacity="0.16"
      />
      <path
        d="M18.25 14.25c.3 1.55 1.15 2.4 2.75 2.75-1.6.35-2.45 1.2-2.75 2.75-.3-1.55-1.15-2.4-2.75-2.75 1.6-.35 2.45-1.2 2.75-2.75Z"
        fill="currentColor"
        fillOpacity="0.18"
      />
    </StarSvg>
  );
}

/** Friendly capsule AI companion visor (replaces generic boxy robot). */
export function StarBot(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <rect x="4" y="6.25" width="16" height="12.75" rx="4.5" fill="currentColor" fillOpacity="0.11" />
      <path d="M12 6.25V3.5" />
      <circle cx="12" cy="3.25" r="1" fill="currentColor" stroke="none" />
      <path d="M9.5 11.75v1.5M14.5 11.75v1.5" strokeWidth="2.1" />
      <path d="M2.25 11.25v2.5M21.75 11.25v2.5" />
    </StarSvg>
  );
}

export function StarShield(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path
        d="M12 3.25 5.5 5.85a1.5 1.5 0 0 0-.95 1.4v4.4c0 4.55 3.05 7.9 7.45 9.35 4.4-1.45 7.45-4.8 7.45-9.35v-4.4a1.5 1.5 0 0 0-.95-1.4L12 3.25Z"
        fill="currentColor"
        fillOpacity="0.11"
      />
      <path d="M9.6 12.1 11.25 13.75 14.75 10.25" />
    </StarSvg>
  );
}

export function StarListChecks(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path d="M4.25 7.25 5.75 8.75 8.5 5.75" />
      <path d="M4.25 12.25 5.75 13.75 8.5 10.75" />
      <path d="M4.25 17.25 5.75 18.75 8.5 15.75" />
      <path d="M12 7.5h7.75M12 12.5h7.75M12 17.5h5.25" />
    </StarSvg>
  );
}

export function StarTarget(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <circle cx="12" cy="12" r="8.5" fill="currentColor" fillOpacity="0.08" />
      <circle cx="12" cy="12" r="4.6" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </StarSvg>
  );
}

export function StarWorkflow(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <rect x="3.5" y="3.75" width="6" height="6" rx="2" fill="currentColor" fillOpacity="0.14" />
      <rect x="14.5" y="14.25" width="6" height="6" rx="2" fill="currentColor" fillOpacity="0.14" />
      <path d="M9.5 6.75h4.5a3.5 3.5 0 0 1 3.5 3.5v4" />
      <path d="M6.5 9.75v4a3.5 3.5 0 0 0 3.5 3.5h4.5" />
    </StarSvg>
  );
}

export function StarArrowUp(props: StarIconProps) {
  return (
    <StarSvg defaultStrokeWidth={1.9} {...props}>
      <path d="M12 19V5.5" />
      <path d="M6.5 10.75 12 5.25l5.5 5.5" />
    </StarSvg>
  );
}

/** Soft-rounded squircle stop mark. */
export function StarStop({ size = 16, style, ...props }: StarIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      {...props}
      style={withScaledIconStyle(size, style)}
    >
      <rect x="5.5" y="5.5" width="13" height="13" rx="3.75" />
    </svg>
  );
}

export function StarPlus(props: StarIconProps) {
  return (
    <StarSvg defaultStrokeWidth={1.8} {...props}>
      <path d="M12 5.25v13.5M5.25 12h13.5" />
    </StarSvg>
  );
}

export function StarMic(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <rect x="8.75" y="3.5" width="6.5" height="10.25" rx="3.25" fill="currentColor" fillOpacity="0.14" />
      <path d="M5.75 11.25a6.25 6.25 0 0 0 12.5 0" />
      <path d="M12 17.5v3M9 20.5h6" />
    </StarSvg>
  );
}

export function StarWaveform(props: StarIconProps) {
  return (
    <StarSvg defaultStrokeWidth={1.85} {...props}>
      <path d="M4 10.25v3.5M8 7v10M12 4.25v15.5M16 7.75v8.5M20 10.25v3.5" />
    </StarSvg>
  );
}

export function StarZap(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path
        d="M13.2 3.25 5.75 13.1h5.45l-.95 7.65 8-9.85h-5.5l.45-7.65Z"
        fill="currentColor"
        fillOpacity="0.15"
      />
    </StarSvg>
  );
}

/* ============================================================================
 * Settings Destinations & Work Panel Surfaces
 * ========================================================================== */

export function StarChat(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path
        d="M6.75 4.25h10.5A3.25 3.25 0 0 1 20.5 7.5v6.75a3.25 3.25 0 0 1-3.25 3.25h-6.1l-4.4 2.75v-2.75H6.75A3.25 3.25 0 0 1 3.5 14.25V7.5a3.25 3.25 0 0 1 3.25-3.25Z"
        fill="currentColor"
        fillOpacity="0.11"
      />
      <path d="M8.5 9.75h7M8.5 13h4.5" />
    </StarSvg>
  );
}

export function StarPalette(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path
        d="M12 3.5a8.5 8.5 0 0 0 0 17h1.3a2.2 2.2 0 0 0 1.65-3.65 2.05 2.05 0 0 1 1.55-3.4h1.35A2.65 2.65 0 0 0 20.5 10.8C20.5 6.75 16.7 3.5 12 3.5Z"
        fill="currentColor"
        fillOpacity="0.10"
      />
      <circle cx="8.25" cy="10.25" r="1" fill="currentColor" stroke="none" />
      <circle cx="11.25" cy="7.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="15.25" cy="8.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="8.5" cy="14.25" r="1" fill="currentColor" stroke="none" />
    </StarSvg>
  );
}

export function StarKeyboard(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <rect x="3" y="5.75" width="18" height="12.5" rx="3.25" fill="currentColor" fillOpacity="0.10" />
      <path d="M7 10h.5M10.25 10h.5M13.5 10h.5M16.75 10h.5M8.5 14.25h7" />
    </StarSvg>
  );
}

export function StarSliders(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path d="M4 7.25h5M13.5 7.25H20M4 12h10.5M19 12h1M4 16.75h3M11.5 16.75H20" />
      <circle cx="11.25" cy="7.25" r="2" fill="currentColor" fillOpacity="0.18" />
      <circle cx="16.75" cy="12" r="2" fill="currentColor" fillOpacity="0.18" />
      <circle cx="9.25" cy="16.75" r="2" fill="currentColor" fillOpacity="0.18" />
    </StarSvg>
  );
}

export function StarBookOpen(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path
        d="M12 6.5c-1.8-1.45-4.4-2-7.5-2A1.5 1.5 0 0 0 3 6v11.5A1.5 1.5 0 0 0 4.5 19c3.1 0 5.7.55 7.5 2 1.8-1.45 4.4-2 7.5-2a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5c-3.1 0-5.7.55-7.5 2Z"
        fill="currentColor"
        fillOpacity="0.10"
      />
      <path d="M12 6.5V21" />
    </StarSvg>
  );
}

export function StarServer(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <rect x="3.5" y="4.25" width="17" height="6.5" rx="2.5" fill="currentColor" fillOpacity="0.11" />
      <rect x="3.5" y="13.25" width="17" height="6.5" rx="2.5" fill="currentColor" fillOpacity="0.11" />
      <circle cx="7.25" cy="7.5" r="1" fill="currentColor" stroke="none" />
      <circle cx="7.25" cy="16.5" r="1" fill="currentColor" stroke="none" />
      <path d="M11 7.5h5.5M11 16.5h5.5" />
    </StarSvg>
  );
}

export function StarArchive(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <rect x="3" y="4.25" width="18" height="4.5" rx="1.8" fill="currentColor" fillOpacity="0.14" />
      <path d="M4.75 8.75v8.5A2.5 2.5 0 0 0 7.25 19.75h9.5a2.5 2.5 0 0 0 2.5-2.5v-8.5" />
      <path d="M9.75 13.25h4.5" />
    </StarSvg>
  );
}

export function StarMonitor(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <rect x="3" y="4" width="18" height="12.5" rx="3" fill="currentColor" fillOpacity="0.10" />
      <path d="M9 20h6M12 16.5V20" />
    </StarSvg>
  );
}

export function StarCloudDown(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path
        d="M7.5 18.25h9.5a3.75 3.75 0 0 0 .5-7.46 5.5 5.5 0 0 0-10.65-1.3A4.25 4.25 0 0 0 7.5 18.25Z"
        fill="currentColor"
        fillOpacity="0.10"
      />
      <path d="M12 11.25v5.5M9.75 14.5 12 16.75l2.25-2.25" />
    </StarSvg>
  );
}

export function StarGlobe(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <circle cx="12" cy="12" r="8.5" fill="currentColor" fillOpacity="0.09" />
      <ellipse cx="12" cy="12" rx="3.8" ry="8.5" />
      <path d="M3.8 12h16.4" />
    </StarSvg>
  );
}

export function StarTerminal(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <rect x="3" y="4.25" width="18" height="15.5" rx="3.25" fill="currentColor" fillOpacity="0.10" />
      <path d="m7.5 9.75 3 2.5-3 2.5" />
      <path d="M12.5 15h4" />
    </StarSvg>
  );
}

export function StarBrowser(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <rect x="3" y="4.25" width="18" height="15.5" rx="3.25" />
      <path
        d="M6.25 4.25h11.5A3.25 3.25 0 0 1 21 7.5v1.75H3V7.5a3.25 3.25 0 0 1 3.25-3.25Z"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="none"
      />
      <path d="M3.2 9.25h17.6" />
      <circle cx="6.25" cy="6.8" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="9" cy="6.8" r="0.8" fill="currentColor" stroke="none" />
    </StarSvg>
  );
}

export function StarDiff(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <path
        d="M7 3.5h6.5L19 9v9a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 18V6A2.5 2.5 0 0 1 7 3.5Z"
        fill="currentColor"
        fillOpacity="0.09"
      />
      <path d="M13.25 3.75V8a1.25 1.25 0 0 0 1.25 1.25h4.25" />
      <path d="M11.5 10.6v3.2M9.9 12.2h3.2M9.9 16.6h3.2" />
    </StarSvg>
  );
}

export function StarBranch(props: StarIconProps) {
  return (
    <StarSvg {...props}>
      <circle cx="6.5" cy="6.5" r="2.25" fill="currentColor" fillOpacity="0.16" />
      <circle cx="17.5" cy="6.5" r="2.25" fill="currentColor" fillOpacity="0.16" />
      <circle cx="12" cy="17.5" r="2.25" fill="currentColor" fillOpacity="0.16" />
      <path d="M6.5 8.75v1.25A3 3 0 0 0 9.5 13h5a3 3 0 0 0 3-3V8.75" />
      <path d="M12 13v2.25" />
    </StarSvg>
  );
}
