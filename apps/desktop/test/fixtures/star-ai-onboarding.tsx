import { createRoot } from "react-dom/client";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { flattenCatalog } from "@pi-desktop/i18n/locale-info";
import { en } from "@pi-desktop/i18n/locales/en";
import { IPC, type StarAiCatalog } from "@pi-desktop/shared";
import { StartupGuideDialog } from "../../src/features/startup/StartupGuideDialog";
import { DirectoryNotice } from "../../src/features/chat/composer/ComposerModelList";
import { starAiEn } from "../../src/locales/star-ai";
import { useAppStore } from "../../src/stores/app-store";
import "../../src/styles/tokens.css";
import "../../src/styles/ui-kit.css";
import "../../src/styles/settings.css";
import "../../src/styles/startup-overlays.css";
import "../../src/styles/service-setup.css";

let catalog: StarAiCatalog = { account: null, groups: [], selection: null };
const fastDescription = "实际倍率0.375-模型默认为Ultra fast 8倍计价8倍速度";
const grants = [
  { id: "gpt顶级渠道", label: "gpt顶级渠道", ratio: 0.25, chatModels: ["gpt-6.2-astra"], models: ["gpt-6.2-astra"] },
  { id: "gpt ultra fast", label: "gpt ultra fast", ratio: 3, description: fastDescription, chatModels: ["gpt-6.2-astra", "claude-sonnet"], models: ["gpt-6.2-astra", "claude-sonnet", "gpt-image-1"] },
  { id: "视频生成组", label: "视频生成组", chatModels: [], models: ["text-embedding-3-small", "gpt-image-1"] },
];
let failNextCatalog = false;
const calls: unknown[] = [];
const settings = { defaultProviderId: "", defaultModelId: "" };
Object.assign(window, { piDesktop: {
  channels: IPC,
  on: () => () => undefined,
  invoke: async (channel: string, input: { group: string; model: string }) => {
    switch (channel) {
      case IPC.invoke.starAiLogin:
        calls.push("login");
        catalog = { account: { id: 1, name: "Test account" }, groups: grants,
          videoModels: [{ model: "happywan-1", description: "Video", billing_mode: "per-second", prices: { "720p": 0.3 }, resolutions: ["720p"], ratios: ["16:9"], min_seconds: 2, max_seconds: 45, default_seconds: 5, min_images: 0, max_images: 50, max_videos: 10, max_audio: 10 }],
          selection: { group: grants[0].id, model: "gpt-6.2-astra", providerId: "starai-managed-base" } };
        Object.assign(settings, { defaultProviderId: "starai-managed-base", defaultModelId: "gpt-6.2-astra" });
        return { ok: true, data: catalog };
      case IPC.invoke.starAiCatalog:
        if (failNextCatalog) {
          failNextCatalog = false;
          return { ok: false, error: { code: "STARAI_UNAVAILABLE", message: "Marketplace unavailable" } };
        }
        return { ok: true, data: catalog };
      case IPC.invoke.starAiSetVideoModel:
        catalog = { ...catalog, videoPreference: input.model };
        return { ok: true, data: catalog };
      case IPC.invoke.starAiActivate: {
        calls.push(input);
        const selection = { ...input, providerId: `starai-managed-${input.group}` };
        catalog = { ...catalog, selection };
        Object.assign(settings, { defaultProviderId: selection.providerId, defaultModelId: input.model });
        catalog = { ...catalog, groups: [grants[1]] };
        return { ok: true, data: { ...selection, catalog } };
      }
      case IPC.invoke.starAiLogout:
        calls.push("logout");
        catalog = { account: null, groups: [], selection: null };
        Object.assign(settings, { defaultProviderId: "", defaultModelId: "" });
        return { ok: true, data: { ok: true } };
      case IPC.invoke.providersList: return { ok: true, data: { providers: [] } };
      case IPC.invoke.sessionList: return { ok: true, data: { sessions: [] } };
      case IPC.invoke.appGetOnboarding: return { ok: true, data: {} };
      case IPC.invoke.settingsGet: return { ok: true, data: { ...settings } };
      default: return { ok: false, error: { code: "UNAVAILABLE", message: "Unavailable in fixture" } };
    }
  },
} });

async function until<T>(read: () => T | null | undefined | false): Promise<T> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const result = read();
    if (result) return result;
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
  throw new Error("Control did not appear: " + read.toString());
}

async function click(selector: string, text?: string) {
  const button = await until(() => [...document.querySelectorAll<HTMLButtonElement>(selector)].find(
    (entry) => !entry.disabled && (text == null || entry.innerText.trim() === text),
  )).catch(() => { throw new Error(`Missing ${selector} ${text ?? ""}`); });
  button.scrollIntoView({ block: "nearest", behavior: "instant" });
  button.click();
}

async function probe() {
  await i18n.use(initReactI18next).init({
    lng: "en", resources: { en: { translation: flattenCatalog(en), starAi: starAiEn } },
  });
  useAppStore.setState({ settings: { ...settings } as NonNullable<ReturnType<typeof useAppStore.getState>["settings"]> });
  createRoot(document.querySelector("#root")!).render(
    <StartupGuideDialog plan={{ audience: "new", steps: ["model", "launcher"] }}
      hasUsableModel={false} onExit={() => undefined} />,
  );
  await until(() => document.querySelector('[data-surface="startup-guide"][data-step="model"]'));
  await click("button", "Sign in to StarAI");
  await until(() => document.querySelector('button[aria-label="Model"]')?.textContent === "gpt-6.2-astra"
    && [...document.querySelectorAll(".settings-row-detail")].some((entry) => entry.textContent === "Current default"));
  if (document.querySelector('button[data-service="media"]')) {
    throw new Error("View-only media service card should not appear in model picker");
  }
  const selectedService = document.querySelector('button[data-service="gpt"][aria-checked="true"]');
  const selectedGroup = document.querySelector('button[aria-label="Model group"]');
  if (!selectedService || !selectedGroup?.textContent?.includes("gpt顶级渠道")) {
    throw new Error("Sign-in must restore the catalog's GPT service and top-tier group");
  }
  await click('button[aria-label="Video generation"]');
  await click('[role="option"]', 'happywan-1');
  await until(() => document.querySelector('button[aria-label="Video generation"]')?.textContent === "happywan-1");
  if (settings.defaultModelId !== "gpt-6.2-astra") throw new Error("Video preference replaced chat default");
  await click('button[aria-label="Model group"]');
  if ([...document.querySelectorAll('[role="option"]')].some((entry) => entry.textContent?.includes("视频生成组"))) {
    throw new Error("GPT service contains a media group");
  }
  const fastOption = await until(() => [...document.querySelectorAll('[role="option"]')].find((entry) => entry.textContent === "gpt ultra fast · 3×"));
  const help = await until(() => fastOption.parentElement?.querySelector<HTMLButtonElement>(".ui-help-icon"));
  help.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
  await until(() => document.querySelector('[role="tooltip"]')?.textContent === fastDescription);
  help.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse", relatedTarget: fastOption }));
  await until(() => !document.querySelector('[role="tooltip"]'));
  await click('[role="option"]', "gpt ultra fast · 3×");
  await click('button[aria-label="Model"]');
  if ([...document.querySelectorAll('button[role="option"]')].some((entry) => entry.textContent?.includes("gpt-image-1"))) {
    throw new Error("View-only image model should not appear in chat model selector");
  }
  const headings = [...document.querySelectorAll(".provider-service-group")].map((entry) => entry.textContent);
  if (headings.length !== 1 || headings[0] !== "gpt ultra fast") throw new Error("Model list is split by model name instead of site group");
  await click('[role="option"]', "gpt-6.2-astra");
  await until(() => settings.defaultProviderId === "starai-managed-gpt ultra fast" && settings.defaultModelId === "gpt-6.2-astra"
    && [...document.querySelectorAll(".settings-row-detail")].some((entry) => entry.textContent === "Current default"));
  if (document.querySelector('button[data-service="media"]')) throw new Error("Activation retained a removed group");
  failNextCatalog = true;
  await click('button[aria-label="Refresh groups and models"]');
  await until(() => document.querySelector('[role="alert"]') && !document.querySelector('button[data-service]'));
  await click('button[aria-label="Refresh groups and models"]');
  await until(() => document.querySelector('button[aria-label="Model"]')?.textContent === "gpt-6.2-astra");
  await click("button", "Sign out");
  await until(() => [...document.querySelectorAll("button")].some((entry) => !entry.disabled && entry.innerText === "Sign in to StarAI"));
  const area = document.body.appendChild(document.createElement("div"));
  const root = createRoot(area);
  const { receiveStarAiDirectory } = useAppStore.getState();
  receiveStarAiDirectory({ phase: "connecting" });
  root.render(<DirectoryNotice t={i18n.t} query="" empty />);
  await until(() => area.textContent?.includes(starAiEn.connecting));
  receiveStarAiDirectory({ phase: "syncing", preview: ["preview-only"] });
  await until(() => area.textContent?.includes("preview-only"));
  if (area.querySelector("button,[data-model-index],[tabindex]") || !area.querySelector('[aria-disabled="true"]')) throw new Error("Selectable preview");
  receiveStarAiDirectory({ phase: "failed" });
  await until(() => area.querySelector("button"));
  area.querySelector("button")!.click();
  await until(() => calls.length === 4 && calls.at(-1) === "login");
  receiveStarAiDirectory({ phase: "ready" });
  await until(() => area.textContent === starAiEn.emptyDirectory);
  root.render(<DirectoryNotice t={i18n.t} query="missing" empty />);
  await until(() => area.textContent === i18n.t("chat.noModelResults"));
  root.unmount();
  return calls;
}
Object.assign(window, { probe });
