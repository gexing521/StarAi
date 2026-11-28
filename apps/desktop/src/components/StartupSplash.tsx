import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { BrandLogo } from "./BrandLogo";
import { StartupSplashParticles } from "./StartupSplashParticles";
import { cx } from "./ui";

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Full-window boot surface shown until host/settings bootstrap finishes. */
export function StartupSplash({ exiting = false }: { exiting?: boolean }) {
  const { t } = useTranslation();
  const markRef = useRef<HTMLDivElement>(null);
  const [reducedMotion] = useState(prefersReducedMotion);
  const [formed, setFormed] = useState(reducedMotion);

  return (
    <div
      className={cx("startup-splash", exiting && "is-exiting")}
      role="status"
      aria-live="polite"
      aria-busy={!exiting}
      data-testid="startup-splash"
    >
      {!reducedMotion ? (
        <StartupSplashParticles anchorRef={markRef} onFormed={() => setFormed(true)} />
      ) : null}
      <div className={cx("startup-splash-card", !reducedMotion && "is-particle")}>
        <div
          ref={markRef}
          className={cx("startup-splash-mark", !reducedMotion && "is-particle")}
          aria-hidden
        >
          <span className="startup-splash-mark-fallback">
            <BrandLogo size={64} />
          </span>
        </div>
        <div className={cx("startup-splash-copy", !reducedMotion && !formed && "is-pending")}>
          <div className="startup-splash-name">{t("app.shellName")}</div>
          <div className="startup-splash-tagline">{t("app.tagline")}</div>
        </div>
        <div className={cx("startup-splash-track", !reducedMotion && !formed && "is-pending")} aria-hidden>
          <span className="startup-splash-bar" />
        </div>
        <span className="sr-only">{t("app.starting")}</span>
      </div>
    </div>
  );
}
