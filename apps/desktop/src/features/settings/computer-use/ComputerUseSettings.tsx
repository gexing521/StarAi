import { useState } from "react";
import type { TFunction } from "i18next";
import {
  COMPUTER_USE_DEFAULTS,
  type AppSettings,
  type ComputerCaptureMode,
  type ComputerUseSettings as ComputerUseSettingsValue,
  needsAccessibilityRequest,
} from "@pi-desktop/shared";
import { Badge, Button, SettingsToggle } from "../../../components/ui";
import { SettingsMenuSelect } from "../../../components/settings/SettingsMenuSelect";
import { SettingsCard, SettingsRow } from "../primitives";
import { computerUseApi } from "../../computer-use/computer-use-api";
import { useComputerPermission } from "../../computer-use/use-computer-permission";

/**
 * Computer use settings (ADR 0342, ADR 0344).
 *
 * The active conversation supplies the model for both planning and review.
 * The switch is the consent: the agent mints its own desktop-scope grant once
 * it is on. The compact card keeps controls and actionable status only.
 *
 * There is no input-approval row: `confirm-each` has no approval card behind it
 * yet, and a control that narrows nothing would misrepresent the capability.
 */
export function ComputerUseSettings({
  t,
  settings,
  saveSettings,
}: {
  t: TFunction;
  settings: AppSettings;
  saveSettings: (patch: Partial<AppSettings>) => Promise<void>;
}) {
  const value: ComputerUseSettingsValue = settings.computerUse ?? { enabled: false };
  const { capabilities, requesting, waiting, errorCode, requestPermission } = useComputerPermission();
  const [relaunching, setRelaunching] = useState(false);

  const captureMode = value.defaultCapture ?? COMPUTER_USE_DEFAULTS.capture;
  const unsupported = capabilities?.backend === "unsupported";
  const accessibility = capabilities?.applicationAccessibility ?? capabilities?.accessibility;
  const backendPermissionMissing = capabilities?.applicationAccessibility === "granted"
    && capabilities.accessibility !== "granted";

  const patch = (next: Partial<ComputerUseSettingsValue>) =>
    void saveSettings({ computerUse: { ...value, ...next } });

  return (
    <SettingsCard title={t("computerUse.title")}>
      <SettingsRow title={t("computerUse.enable")}>
        <SettingsToggle
          label={t("computerUse.enable")}
          checked={value.enabled}
          onChange={() => {
            const nextEnabled = !value.enabled;
            patch({ enabled: nextEnabled });
            if (nextEnabled && capabilities && needsAccessibilityRequest(capabilities)) {
              void requestPermission();
            }
          }}
        />
      </SettingsRow>

      {/* Readable before enabling: a platform without a backend should say so
          rather than let the user turn on a feature that cannot act. */}
      <SettingsRow title={t("computerUse.platform")}>
        <div className="computer-use-platform-status">
          {capabilities ? (
            <>
              <Badge tone={unsupported ? "warning" : "neutral"}>
                {unsupported ? t("computerUse.platformUnsupported") : capabilities.backend}
              </Badge>
              {needsAccessibilityRequest(capabilities) ? (
                <Button
                  size="sm"
                  className="computer-use-permission-button"
                  title={t("computerUse.requestPermission")}
                  disabled={requesting}
                  aria-busy={requesting}
                  onClick={() => { void requestPermission(); }}
                >
                  {requesting ? t("computerUse.requestingPermission") : t(`computerUse.permission.${accessibility}`)}
                </Button>
              ) : (
                <Badge tone={accessibility === "granted" ? "neutral" : "warning"}>
                  {t(`computerUse.permission.${accessibility}`)}
                </Badge>
              )}
              {capabilities.platform === "win32" && capabilities.elevated === true && (
                <Badge tone="neutral">{t("computerUse.windowsElevated")}</Badge>
              )}
              {capabilities.platform === "win32" && capabilities.elevated === false && (
                <Button
                  size="sm"
                  className="computer-use-permission-button"
                  disabled={relaunching}
                  aria-busy={relaunching}
                  onClick={() => {
                    setRelaunching(true);
                    void computerUseApi.relaunchElevated().finally(() => setRelaunching(false));
                  }}
                >
                  {relaunching ? t("computerUse.relaunchingElevated") : t("computerUse.relaunchElevated")}
                </Button>
              )}
            </>
          ) : (
            <span className="settings-hint">{t("computerUse.platformUnknown")}</span>
          )}
        </div>
      </SettingsRow>
      {(waiting || errorCode) && (
        <p className="computer-use-status-error" role="status">
          {errorCode
            ? t("computerUse.permissionRequestFailed", { code: errorCode })
            : t("computerUse.permissionPending")}
        </p>
      )}
      {backendPermissionMissing && (
        <p className="computer-use-status-error" role="status">
          {t("computerUse.backendPermissionMissing")}
        </p>
      )}

      {value.enabled && (
        <SettingsRow
          title={t("computerUse.capture")}
          detail={captureMode === "a11y-and-pixels" ? t("computerUse.reviewSharing") : undefined}
        >
          <SettingsMenuSelect
            label={t("computerUse.capture")}
            value={captureMode}
            onChange={(next) => patch({ defaultCapture: next as ComputerCaptureMode })}
            options={[
              { id: "a11y-and-pixels", label: t("computerUse.captureWithPixels") },
              { id: "a11y-only", label: t("computerUse.captureA11yOnly") },
            ]}
          />
        </SettingsRow>
      )}
    </SettingsCard>
  );
}
