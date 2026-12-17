import { useEffect, useMemo, useRef } from "react";
import { employeeRoute } from "../../../common/employee-routing";
import { Bot, Check, ChevronDown, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { imageGenerationBindings } from "@pi-desktop/shared";
import {
  composerModelDisplayName,
  composerModelsForProvider,
  sameComposerModelId,
} from "../../lib/composer-models";
import { providerDisplayName } from "../../lib/provider-display";
import { useAppStore } from "../../stores/app-store";
import { ComposerModelList } from "../../features/chat/composer/ComposerModelList";
import { useComposerModelMenu } from "../../features/chat/composer/hooks/useComposerModelMenu";
import { AnchoredMenu } from "../settings/AnchoredMenu";
import { cx } from "../ui";

function parsePin(raw: string): { providerId: string; modelId: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const slash = trimmed.indexOf("/");
  if (slash <= 0 || slash >= trimmed.length - 1) return null;
  return {
    providerId: trimmed.slice(0, slash).trim(),
    modelId: trimmed.slice(slash + 1).trim(),
  };
}

/**
 * Categorized, searchable model selector for AI Employees.
 * Reuses StarAI's service-card + channel-group + search model browser so dozens
 * of relay channels never spill into a flat ungrouped native <select>.
 */
export function EmployeeModelPicker({
  value,
  employeeId,
  disabled = false,
  onChange,
}: {
  /** Stored pin (`providerId/modelId`), or empty string to inherit session default. */
  value: string;
  employeeId?: string;
  disabled?: boolean;
  onChange: (nextPin: string) => void;
}) {
  const { t } = useTranslation();
  const providers = useAppStore((s) => s.providers);
  const providerModels = useAppStore((s) => s.providerModels);
  const loadProviderModels = useAppStore((s) => s.loadProviderModels);
  const settings = useAppStore((s) => s.settings);

  const parsed = useMemo(() => parsePin(value), [value]);

  const provider = useMemo(() => {
    if (!parsed) return undefined;
    const exact = providers.find((p) => p.id === parsed.providerId);
    if (exact) return exact;
    const needle = parsed.providerId.toLowerCase();
    return providers.find(
      (p) =>
        p.vendorKey?.toLowerCase() === needle ||
        p.name?.toLowerCase() === needle,
    );
  }, [providers, parsed]);

  useEffect(() => {
    if (provider?.id && !providerModels[provider.id]) {
      void loadProviderModels(provider.id);
    }
  }, [provider?.id, providerModels, loadProviderModels]);

  const images = useMemo(
    () =>
      imageGenerationBindings(
        settings?.imageGenerationModels,
        settings?.imageGeneration,
      ),
    [settings?.imageGenerationModels, settings?.imageGeneration],
  );

  const selectedModel = useMemo(() => {
    if (!provider || !parsed) return undefined;
    return composerModelsForProvider(
      provider,
      providerModels[provider.id],
      images,
    ).find((m) => sameComposerModelId(m.modelId, parsed.modelId));
  }, [provider, parsed, providerModels, images]);

  const closeMenuRef = useRef<() => void>(() => {});
  const controller = useComposerModelMenu({
    mode: "agent",
    activeSessionId: null,
    provider,
    modelId: parsed?.modelId,
    thinkingProvider: null,
    thinkingLevel: "off",
    controlsBlocked: disabled,
    configureActiveSession: async (configuration) => {
      if (configuration.providerId && configuration.modelId) {
        onChange(`${configuration.providerId}/${configuration.modelId}`);
        closeMenuRef.current();
      }
    },
  });
  closeMenuRef.current = () => controller.setOpen(false);

  const automatic = employeeRoute(employeeId, providers);
  const defaultLabel = automatic
    ? t("employees.editor.modelAutomatic", { model: automatic.modelId })
    : t("employees.editor.modelInherit");
  const isInherit = !parsed;
  const primaryLabel = isInherit
    ? defaultLabel
    : provider && selectedModel
      ? composerModelDisplayName(provider, parsed.modelId)
      : parsed.modelId;

  const secondaryLabel = isInherit
    ? providers.find(p => p.id === automatic?.providerId)?.starAiGroup?.id ?? ""
    : provider && selectedModel && provider.enabled
      ? providerDisplayName(provider)
      : t("employees.editor.modelUnavailable");

  return (
    <div className="emp-model-picker" data-testid="employee-model-picker">
      <AnchoredMenu
        className="emp-model-anchor"
        open={controller.open}
        onClose={() => controller.setOpen(false)}
        menuClassName={cx(
          "composer-model-menu composer-model-thinking-menu emp-model-menu",
          controller.showSectionRail && "has-rail",
        )}
        label={t("employees.editor.modelLabel")}
        role="menu"
        align="start"
        side="bottom"
        initialFocus="input"
        onMenuKeyDown={controller.onMenuKeyDown}
        trigger={(ref) => (
          <div className="emp-model-trigger-wrap">
            <button
              ref={ref}
              type="button"
              className={cx(
                "emp-model-trigger",
                controller.open && "is-open",
                !isInherit && "has-value",
              )}
              disabled={disabled}
              aria-haspopup="menu"
              aria-expanded={controller.open}
              aria-label={t("employees.editor.modelLabel")}
              onClick={() => {
                if (!controller.open) {
                  controller.setQuery("");
                  controller.setModelHighlight(-1);
                }
                controller.setOpen((current) => !current);
              }}
            >
              <span className="emp-model-trigger-icon" aria-hidden>
                <Bot size={15} />
              </span>
              <span className="emp-model-trigger-main">
                <span className="emp-model-trigger-name">{primaryLabel}</span>
                {secondaryLabel ? (
                  <span className="emp-model-trigger-provider" title={secondaryLabel}>
                    {secondaryLabel}
                  </span>
                ) : null}
              </span>
              <ChevronDown
                size={14}
                aria-hidden
                className={cx(
                  "emp-model-trigger-chevron",
                  controller.open && "is-open",
                )}
              />
            </button>
            {!isInherit && !disabled ? (
              <button
                type="button"
                className="emp-model-clear"
                title={t("employees.editor.modelClear")}
                aria-label={t("employees.editor.modelClear")}
                onClick={() => onChange("")}
              >
                <X size={13} />
              </button>
            ) : null}
          </div>
        )}
      >
        <div
          className="composer-menu-root"
          onMouseMove={() => controller.setModelHighlight(-1)}
          onMouseLeave={() => controller.setModelHighlight(-1)}
        >
          <button
            type="button"
            role="menuitemradio"
            aria-checked={isInherit}
            className={cx("emp-model-inherit-btn", isInherit && "is-active")}
            onClick={() => {
              onChange("");
              controller.setOpen(false);
            }}
          >
            <span>{defaultLabel}</span>
            {isInherit ? <Check size={13} aria-hidden /> : null}
          </button>
          <div className="emp-model-menu-divider" />
          <ComposerModelList
            t={t}
            query={controller.query}
            setQuery={controller.setQuery}
            modelSearchRef={controller.modelSearchRef}
            modelListRef={controller.modelListRef}
            modelGroups={controller.modelGroups}
            modelHighlight={controller.modelHighlight}
            recentEntries={controller.recentEntries}
            sections={controller.sections}
            activeSection={controller.activeSection}
            sectionStep={controller.sectionStep}
            selectSection={controller.selectSection}
            serviceGroups={controller.serviceGroups}
            selectedGroup={controller.selectedGroup}
            selectGroup={controller.selectGroup}
            showSectionRail={controller.showSectionRail}
            searching={controller.searching}
            paneRows={controller.paneRows}
            setModelHighlight={controller.setModelHighlight}
            selectModel={controller.selectModel}
            selectedProviderId={provider?.id}
            selectedModelId={parsed?.modelId}
          />
        </div>
      </AnchoredMenu>
    </div>
  );
}
