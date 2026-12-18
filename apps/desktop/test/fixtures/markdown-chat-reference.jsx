import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { catalogs } from "@pi-desktop/i18n";
import { Markdown } from "../../src/components/Markdown";
import { useAppStore } from "../../src/stores/app-store";

const i18n = createInstance();
await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } }, interpolation: { escapeValue: false } });
useAppStore.setState({ activeSessionId: "chat-fixture", page: "chat", settings: { linkOpenTarget: "external" },
  pluginViews: [{ pluginId: "pi.browser", viewId: "browser" }] });
window.chatResult = () => {
  const { workPanelFileRequest, workPanelOpen, workPanelTabs, toasts } = useAppStore.getState();
  return { file: workPanelFileRequest, toast: toasts.at(-1)?.message,
    pages: workPanelOpen ? workPanelTabs.filter(t => t.resource === "pi.browser/browser").map(t => t.location) : [] };
};
const source = [
  '[open report](./report.md%23L12?raw=1#L7:2)',
  '<a href="https://example.invalid/doc">**docs/label.md**</a>',
  '[missing](./missing.md)',
  '[rejected](../../../outside.md)',
  '文件已创建：[bike_rides_bajie_on_train.html](sandbox:/mnt/data/bike_rides_bajie_on_train.html)',
  '[computer output](computer:///mnt/user-data/outputs/docs/second.htm)',
  '[plain HTML](first.html)',
  '[PDF output](sandbox:/mnt/data/docs/报告%20one.pdf)',
  '[missing output](computer:///mnt/user-data/outputs/no-page.html)',
  '[blocked HTML](sandbox:/mnt/data/../bike_rides_bajie_on_train.html)',
].join('\n\n');
createRoot(document.getElementById("root")).render(<I18nextProvider i18n={i18n}><Markdown source={source} baseDir="docs" /></I18nextProvider>);
