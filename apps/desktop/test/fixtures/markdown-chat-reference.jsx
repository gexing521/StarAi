import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { catalogs } from "@pi-desktop/i18n";
import { Markdown } from "../../src/components/Markdown";
import { useAppStore } from "../../src/stores/app-store";

const i18n = createInstance();
await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } }, interpolation: { escapeValue: false } });
useAppStore.setState({ activeSessionId: "chat-fixture", page: "chat", settings: { linkOpenTarget: "external" } });
window.chatResult = () => {
  const { workPanelFileRequest, toasts } = useAppStore.getState();
  return { file: workPanelFileRequest, toast: toasts.at(-1)?.message };
};
const source = [
  '[open report](./report.md%23L12?raw=1#L7:2)',
  '<a href="https://example.invalid/doc">**docs/label.md**</a>',
  '[missing](./missing.md)',
  '[rejected](../../../outside.md)',
].join('\n\n');
createRoot(document.getElementById("root")).render(<I18nextProvider i18n={i18n}><Markdown source={source} baseDir="docs" /></I18nextProvider>);
