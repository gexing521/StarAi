import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { catalogs, flattenCatalog } from "@pi-desktop/i18n";
import { ChatSurface } from "../../src/components/ChatSurface";
import { SidebarPrimaryNav } from "../../src/components/SidebarNavigation";
import { SessionIdentityBadge } from "../../src/components/employees/EmployeeAvatar";
import { setEditorCaret } from "../../src/features/chat/composer/editor";
import { useAppStore } from "../../src/stores/app-store";
import { useEmployeesStore } from "../../src/stores/employees-store";
import { api } from "../../src/lib/api";
import { employeesApi } from "../../src/lib/employees-api";
import "../../src/styles/globals.css";

const paint = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
function check(value: unknown, label: string) {
  if (!value) throw new Error(`${label}: ${document.body.innerText.slice(0, 400)}`);
}
function hit(selector: string) {
  const el = find(selector);
  check(el, selector);
  const { x, y, width, height } = el.getBoundingClientRect();
  const target = document.elementFromPoint(x + width / 2, y + height / 2);
  check(width && height && el.contains(target), `${selector} covered by ${target?.className} at ${x},${y}`);
  return el;
}
async function click(selector: string) { hit(selector).click(); await paint(); }

async function typeDraft(text: string) {
  const editor = find(".composer-input");
  editor.focus();
  check(editor.isContentEditable && document.activeElement === editor, "editor not focused");
  // A hidden BrowserWindow can move the DOM caret without emitting focusin.
  if (!document.hasFocus()) editor.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  await paint();
  editor.textContent = text;
  setEditorCaret(editor, text.length);
  await paint();
  editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  await paint();
  await paint();
  return editor;
}

async function checkCompletions() {
  const input = await typeDraft("@");
  check(input.textContent === "@" && find('.composer-ac-item'), `no menu: ${input.textContent}, caret ${getSelection()?.anchorOffset}, focus ${document.activeElement?.className}`);
  hit('.composer-ac-item[aria-label="@Member 0"]');
  check(find('.composer-ac-item[aria-label="README.md"]'), "missing project file");
  const editor = await typeDraft("@README");
  hit('.composer-ac-item[aria-label="README.md"]');
  editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await paint();
  check(editor.querySelector(".composer-chip")?.textContent?.includes("README.md"), "file chip");
  await typeDraft("/");
  check(!find('.composer-ac-item') && !find('[role="listbox"]'), "group slash commands");
  await typeDraft("");
}

async function run() {
  await i18n.use(initReactI18next).init({ lng: "zh-CN", keySeparator: false,
    resources: Object.fromEntries((["en", "zh-CN", "zh-TW"] as const).map((locale) =>
      [locale, { translation: flattenCatalog(catalogs[locale]) }])) });
  Object.assign(window, { piDesktop: { invoke: async () => ({ ok: true, data: { sessionId: "test-group", revision: 0, todos: [], tasks: [], plans: [] } }), on: () => () => {} } });
  const employees = Array.from({ length: 12 }, (_, i) => ({ id: `member-${i}`, displayName: `Member ${i}`,
    name: `member-${i}`, avatarTone: "indigo", avatarGlyph: "M", role: "Designer", knowledgeSources: [] }));
  useEmployeesStore.setState({ loaded: true, employees });
  const root = createRoot(find("#root"), { onUncaughtError: (error, info) => {
    document.body.innerText = String(error) + info.componentStack;
  } });
  const id = "test-group";
  let created;
  api.createSession = async (params) => {
    created = { ...params, id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    return { session: created };
  };
  api.fsIndex = async () => ({ entries: [{ path: "README.md", kind: "file" }], truncated: false });
  api.setSettings = async (settings) => settings;
  employeesApi.pickEmployeeAvatarFile = async () => ({ canceled: false, avatarImage: "group-abc.png", dataUrl: "" });
  employeesApi.updateSessionGroupConfig = async (_id, groupConfig) => ({ ok: true, groupConfig });
  useAppStore.setState({ refreshSessions: async () => {}, selectSession: async (sessionId) => {
    useAppStore.setState({ sessions: [created], retainedSessionIds: [sessionId], activeSessionId: sessionId });
  } });
  flushSync(() => root.render(<SidebarPrimaryNav onNewTask={() => {}} />));
  await paint();
  check(find('[data-nav="employees"]').parentElement === find('[data-nav="new-group"]').parentElement, "not a peer");
  await click('[data-nav="new-group"]');
  check(find("dialog").innerText.includes("主理人"), "missing guidance");
  await click(".group-create-roster label:first-child");
  check(find('dialog [type="submit"]').matches(":disabled"), "one member accepted");
  await click(".group-create-roster label:nth-child(2)");
  await click("dialog .group-avatar-picker button");
  await click('dialog [type="submit"]');
  check(!find("dialog") && created.groupConfig.avatarImage === "group-abc.png" && created.groupConfig.leaderId === "member-0", "group creation");
  function Workspace() {
    const session = useAppStore((s) => s.sessions[0]);
    return <div className="app-shell sidebar-collapsed" style={{ "--work-panel-width": "300px" }}>
      <div className="app-chat-shell">
        <section className="main-pane"><div className="conversation-topbar ct-collapsed" /><ChatSurface visible /></section>
        <aside className="work-panel" style={{ animation: "none" }}><div className="work-panel-main">
          <header className="work-panel-header" /><div className="work-panel-body"><SessionIdentityBadge session={session} /></div>
        </div></aside>
      </div>
    </div>;
  }
  flushSync(() => root.render(<Workspace />));
  await paint();
  hit(".group-mention-all");
  check(document.querySelectorAll(".group-avatar").length >= 3, "no single group identity");
  await click('[data-testid="group-inspector-toggle"]');
  await click(".group-inspector-drawer .group-avatar-picker button:last-child");
  check(!useAppStore.getState().sessions[0].groupConfig.avatarImage, "reset photo");
  await click(".group-inspector-head button");
  const user = { id: "msg-1", role: "user", status: "complete", content: "Last visible message", createdAt: new Date().toISOString() };
  const session = { ...created, groupConfig: { ...created.groupConfig, memberIds: employees.map((e) => e.id) } };
  useAppStore.setState({ sessions: [session], workspace: { path: "/repo", name: "repo" }, messages: [user], settings: { chatContentMaxWidth: 760 } });
  await paint();
  await checkCompletions();
  useAppStore.setState({ messages: [user, { ...user, id: "reply", role: "assistant", status: "error", content: "⚠️",
    senderEmployeeId: "member-0", senderSnapshot: { ...employees[0], employeeId: "member-0" },
    routeMeta: { kind: "mention", round: 1, maxRounds: 4, failure: "rateLimit", warnings: ["modelFallback", "noVision"] } }] });
  useEmployeesStore.getState().setGroupRunState({ sessionId: id, running: false, notice: "turnLimit", skippedSpeakerIds: ["member-2"],
    round: 1, maxRounds: 4, activeSpeakerIds: [], queuedSpeakerIds: [] });
  for (const locale of ["en", "zh-TW", "zh-CN"]) {
    await i18n.changeLanguage(locale);
    await paint();
    const failure = i18n.t("groupChat.failures.rateLimit");
    check(!failure.startsWith("groupChat.") && find('.group-msg-failure[role="alert"]')?.innerText === failure, `failure in ${locale}`);
    const warnings = [...document.querySelectorAll(".group-msg-warning")].map((el) => el.textContent);
    for (const key of ["modelFallback", "noVision"]) check(warnings.includes(i18n.t(`groupChat.warnings.${key}`)), `warning ${key} in ${locale}`);
    check(find('.group-composer-routing [role="status"]').innerText.includes("Member 2"), "skipped member name");
  }
  useAppStore.setState({ messages: [user] });
  await paint();
  const handle = hit(".chat-width-handle-right");
  handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  await paint();
  check(useAppStore.getState().settings?.chatContentMaxWidth === 776, "width not saved");
  for (const selector of [".thread-content", ".composer-stack"]) {
    check(Math.abs(find(selector).getBoundingClientRect().width - 776) < 1, `width of ${selector}`);
  }
  handle.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
  await paint();
  check(useAppStore.getState().settings?.chatContentMaxWidth === 760, "width not reset");
  return async (platform: string, theme: string, narrow: boolean) => {
    Object.assign(document.documentElement.dataset, { platform, theme });
    await paint();
    const dock = find(".composer-dock-docked").getBoundingClientRect();
    const reserve = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--composer-dock-height"));
    check(Math.abs(dock.height - reserve) <= 1 && hit(".group-mention-all").getBoundingClientRect().top >= dock.top, "dock reserve");
    const header = hit(".group-member-pill-main").getBoundingClientRect();
    check(header.top >= find(".conversation-topbar").getBoundingClientRect().bottom, "titlebar overlap");
    check(hit(".message-bubble").getBoundingClientRect().bottom <= dock.top, "last message clipped");
    hit(".composer-shell [contenteditable]");
    await click(".group-member-avatar-action");
    hit(".group-member-action-label");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await paint();
    await click('[data-testid="group-inspector-toggle"]');
    const drawer = hit(".group-inspector-head button");
    if (!narrow) {
      check(hit(".group-mention-all").getBoundingClientRect().right < drawer.getBoundingClientRect().left, "mentions behind settings");
      check(find(".composer-shell").getBoundingClientRect().right <= find(".group-inspector-drawer").getBoundingClientRect().left, "dock behind settings");
    } else check(getComputedStyle(find(".group-workbench-main")).visibility === "hidden", "compressed chat column");
    await click(".group-inspector-head button");
    hit(".group-mention-all");
    return Math.round(find(".work-panel").getBoundingClientRect().left);
  };
}
Object.assign(window, { groupWorkspace: run() });
