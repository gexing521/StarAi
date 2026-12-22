import "../../src/styles/ui-kit.css";
import "../../src/styles/overlays.css";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { catalogs } from "@pi-desktop/i18n";
import { Markdown } from "../../src/components/Markdown";
import { useAppStore } from "../../src/stores/app-store";
import { AssistantTurnBody } from "../../src/features/chat/transcript/AssistantTurnBody";
import { ChatFileChoiceDialog } from "../../src/components/ChatFileChoiceDialog";

const i18n = createInstance();
await i18n.init({ lng: "en", resources: { en: { translation: catalogs.en } }, interpolation: { escapeValue: false } });
useAppStore.setState({ activeSessionId: "chat-fixture", page: "chat", settings: { linkOpenTarget: "external" },
  pluginViews: [{ pluginId: "pi.browser", viewId: "browser" }] });
window.confirm = text => { window.deliveryNotice = text; return window.acceptDraft === true; };
window.clearLookupDraft = () => useAppStore.setState({ composerPrefill: null });
window.chatResult = () => {
  const { workPanelFileRequest, workPanelOpen, workPanelTabs, toasts } = useAppStore.getState();
  return { file: workPanelFileRequest, toast: toasts.at(-1)?.message,
    draft: useAppStore.getState().composerPrefill,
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
const paths = ["bike_riding_zhu_bajie.html", "bike_pig_train.html"];
const items = paths.flatMap((path, i) => {
  const review = { version: 1, snapshotId: `snap-${i}`, messageId: `write-${i}`, operation: "write",
    path, root: FIXTURE_SCRATCH, state: "active", status: "added", additions: 1, deletions: 0, hunks: [] };
  const common = { role: "tool", toolStatus: "success", toolArgs: { path }, content: "", createdAt: "2026-12-18T07:46:00Z" };
  return [
    { kind: "tool", message: { ...common, id: review.messageId, toolName: "Write", toolResult: { details: { root: "workspace", review } } } },
    { kind: "tool", message: { ...common, id: `preview-${i}`, toolName: "BrowserPreview" } },
  ];
});
const answer = { id: "reply", role: "assistant", status: "complete", createdAt: "2026-12-18T07:46:47Z",
  content: "文件已经打开:[bike_zhu_bajie_train.html](qw-file://workspace/artifacts/.versions/bike_zhu_bajie_train_001.html)" };
const entry = { kind: "assistant-turn", id: "output", parts: [{ kind: "activity", items }, { kind: "message", message: answer }] };
const noTools = { ...entry, id: "unwritten", parts: [{ kind: "message", message: { ...answer, id: "unwritten-reply",
  content: "文件在这里：[bike_rides_bajie_steps_train.html](qw-file://workspace/artifacts/.versions/bike_rides_bajie_steps_train_001.html)" } }] };
const report = { ...entry, id: "report", parts: [
  { kind: "activity", items: [{ kind: "tool", message: { ...items[0].message, id: "report-write",
    toolResult: { details: { root: "scratch", review: { ...items[0].message.toolResult.details.review, path: "real-report.pdf" } } } } }] },
  { kind: "message", message: { ...answer, id: "report-reply", content: "[Download](reports/renamed.pdf)" } },
] };
const legacy = { ...entry, id: "past", parts: [
  { kind: "activity", items: [
    { kind: "tool", message: { ...items[1].message, id: "earlier-preview", toolArgs: { path: `${FIXTURE_PROJECT}/client/docs/plans/design.html` } } },
    { kind: "tool", message: { ...items[0].message, id: "shell", toolName: "Bash", toolResult: { details: { exitCode: 0 } } } },
  ] },
  { kind: "message", message: { ...answer, id: "past-reply", content: "Updated `docs/plans/design.html` and [choose a report](cases/report.pdf)." } },
] };
const moved = { ...entry, id: "relocated", parts: [{ kind: "message", message: { ...answer, id: "moved-reply",
  senderEmployeeId: "example", content: `[moved report](old/报告%20one.pdf)\n\n\`${FIXTURE_PROJECT}/old/archived data.csv\`` } }] };
createRoot(document.getElementById("root")).render(<I18nextProvider i18n={i18n}>
  <Markdown source={source} baseDir="docs" />
  <AssistantTurnBody entry={entry} isActive={false} />
  <AssistantTurnBody entry={noTools} isActive={false} />
  <AssistantTurnBody entry={report} isActive={false} />
  <AssistantTurnBody entry={legacy} isActive={false} />
  <AssistantTurnBody entry={moved} isActive={false} />
  <ChatFileChoiceDialog />
</I18nextProvider>);
