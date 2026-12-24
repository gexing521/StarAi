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
  const requests: unknown[] = [];
  let finishAvatar: (file?: string) => void;
  employeesApi.generateEmployeeAvatar = (payload) => new Promise((resolve, reject) => {
    requests.push(payload);
    finishAvatar = (avatarImage) => avatarImage
      ? resolve({ avatarImage, dataUrl: "", modelId: "test", providerId: "test", prompt: "" })
      : reject(new Error("Mock generation failed"));
  });
  const generate = ".group-avatar-picker .group-avatar-generate";
  employeesApi.updateSessionGroupConfig = async (_id, groupConfig) => ({ ok: true, groupConfig });
  useAppStore.setState({ refreshSessions: async () => {}, selectSession: async (sessionId) => {
    useAppStore.setState({ sessions: [created], retainedSessionIds: [sessionId], activeSessionId: sessionId });
  } });
  flushSync(() => root.render(<SidebarPrimaryNav onNewTask={() => {}} />));
  await paint();
  check(find('[data-nav="employees"]').parentElement === find('[data-nav="new-group"]').parentElement, "not a peer");
  await click('[data-nav="new-group"]');
  check(find("dialog .starter-team-card") && !find("dialog .group-create-roster"), "expected starter teams first");
  const switchTo = (index: number) => click(`dialog .settings-segment button:nth-child(${index})`);
  await switchTo(2);
  check(find("dialog").innerText.includes("团队负责人"), "missing guidance");
  await click(".group-create-roster label:first-child");
  await switchTo(1);
  check(find("dialog .starter-team-card"), "missing templates after switching");
  await switchTo(2);
  check(find(".group-create-roster label:first-child :checked"), "lost manual selection");
  check(find('dialog [type="submit"]').matches(":disabled"), "one member accepted");
  await click(".group-create-roster label:nth-child(2)");
  await click("dialog .group-avatar-picker button");
  check(find("dialog .group-avatar-picker .emp-hint").innerText.includes("费用"), "visible cost hint");
  await click(generate);
  find(generate).click();
  check(JSON.stringify(requests) === '[{"groupTitle":""}]', "one request without auto-filled member names");
  check(find('dialog [type="submit"]').matches(":disabled") && find(generate).matches(":disabled"), "pending avatar");
  (find("dialog form") as HTMLFormElement).requestSubmit();
  finishAvatar("group-draft.png");
  await paint();
  check(!created && !find('dialog [type="submit"]').matches(":disabled"), "preview before creation");
  await click('dialog [type="submit"]');
  check(!find("dialog") && created.groupConfig.avatarImage === "group-draft.png" && created.groupConfig.leaderId === "member-0", "group creation");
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
  const current = () => useAppStore.getState().sessions[0];
  await click(generate);
  check(JSON.stringify(requests[1]) === '{"groupTitle":""}', "saved default name is not a custom title");
  finishAvatar();
  await paint();
  check(requests.length === 2 && find('.group-avatar-picker [role="alert"]') &&
    current().groupConfig?.avatarImage === "group-draft.png", "generation failure preserves avatar");
  useAppStore.setState({ sessions: [{ ...created, title: "Ocean Lab" }] });
  await paint();
  await click(generate);
  check(JSON.stringify(requests[2]) === '{"groupTitle":"Ocean Lab"}', "only the group title is sent");
  useAppStore.setState({ sessions: [{ ...current(), groupConfig: { ...created.groupConfig, topic: "updated" } }] });
  await paint();
  finishAvatar("group-saved.png");
  await paint();
  check(current().groupConfig?.avatarImage === "group-saved.png" && current().groupConfig?.topic === "updated", "save latest config");
  await click(generate);
  finishAvatar("../invalid.png");
  await paint();
  check(current().groupConfig?.avatarImage === "group-saved.png" && find('.group-avatar-picker [role="alert"]'), "invalid result preserves photo");
  for (const locale of ["en", "zh-TW", "zh-CN"]) {
    await i18n.changeLanguage(locale);
    await paint();
    const picker = find(".group-avatar-picker");
    check(!hit(generate).innerText.includes("groupChat.") && picker.scrollWidth <= picker.clientWidth, `avatar layout ${locale}`);
  }
  await click(".group-inspector-drawer .group-avatar-picker button");
  check(current().groupConfig?.avatarImage === "group-abc.png", "manual replacement");
  await click(".group-inspector-drawer .group-avatar-picker button:last-child");
  check(!useAppStore.getState().sessions[0].groupConfig.avatarImage, "reset photo");
  employeesApi.groupDecisions = async () => [{ messageId: "choice", text: "Framework: React" }];
  await click(".group-memory summary");
  const budget = find(".group-memory select") as HTMLSelectElement;
  check(budget.value === "auto", "default group budget");
  budget.value = "12000";
  budget.dispatchEvent(new Event("change", { bubbles: true }));
  await paint();
  check(current().groupConfig?.contextBudget === 12000, "budget saved");
  budget.value = "auto";
  budget.dispatchEvent(new Event("change", { bubbles: true }));
  await paint();
  check(current().groupConfig?.contextBudget === undefined, "automatic budget restored");
  find('.group-memory [role="switch"]:is([aria-label="召回本群相关消息"])').click();
  await paint();
  check(current().groupConfig?.recallHistory === false, "recall disabled");
  const notes = find(".group-memory textarea");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(notes, "Ocean palette");
  notes.dispatchEvent(new Event("input", { bubbles: true }));
  await paint();
  find(".group-memory section > button").click();
  await paint();
  check(current().groupConfig?.groupMemory === "Ocean palette", "pinned memory saved");
  find(".group-memory-row:last-child button").click();
  await paint();
  check(current().groupConfig?.ignoredDecisions?.includes("choice"), "ignore automatic decision");
  find(".group-memory-row:last-child button").click();
  await paint();
  check(!current().groupConfig?.ignoredDecisions?.length, "restore automatic decision");
  find('.group-memory [role="switch"][aria-label="自动整理决定"]').click();
  await paint();
  check(current().groupConfig?.autoMemory === false && !find(".group-memory").innerText.includes("Framework"), "disable automatic decisions");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(notes, "字".repeat(2500));
  notes.dispatchEvent(new Event("input", { bubbles: true }));
  await paint();
  check(find('.group-memory [role="alert"]') && find(".group-memory section > button").matches(":disabled") &&
    current().groupConfig?.groupMemory === "Ocean palette", "oversized draft preserves saved notes");
  await click(".group-memory summary");
  await click(generate);
  await click(".group-inspector-head button");
  finishAvatar("group-late.png");
  await paint();
  check(!current().groupConfig?.avatarImage, "closed picker ignores late result");
  const user = { id: "msg-1", role: "user", status: "complete", content: "Last visible message", createdAt: new Date().toISOString() };
  const session = { ...created, groupConfig: { ...created.groupConfig, memberIds: employees.map((e) => e.id) } };
  useAppStore.setState({ sessions: [session], workspace: { path: "/repo", name: "repo" }, messages: [user], settings: { chatContentMaxWidth: 760 } });
  await paint();
  async function togglePin(remove: boolean, select = false) {
    const bubble = find(".message-bubble");
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    if (select) {
      const node = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT).nextNode()!;
      selection.setBaseAndExtent(node, 0, node, 4);
    }
    bubble.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 180, clientY: 200 }));
    await paint();
    const action = find('[data-context-menu-item="group-memory"]');
    check(action?.innerText.includes(remove ? "移除" : "置顶"), "group memory context action");
    action.click();
    await paint();
  }
  await togglePin(false, true);
  check(current().groupConfig?.groupMemory === "Last", "pin selected text only");
  const saveConfig = employeesApi.updateSessionGroupConfig;
  employeesApi.updateSessionGroupConfig = async () => { throw new Error("Save unavailable"); };
  await togglePin(true, true);
  check(current().groupConfig?.groupMemory === "Last", "failed removal preserves existing pin");
  employeesApi.updateSessionGroupConfig = saveConfig;
  await togglePin(true, true);
  check(!current().groupConfig?.groupMemory, "remove selected text");
  useAppStore.setState({ messages: [{ ...user, content: "First paragraph\n\nSecond paragraph" }] });
  await paint();
  await togglePin(false);
  check(current().groupConfig?.groupMemory === "First paragraph\n\nSecond paragraph", "pin full message");
  await togglePin(true);
  check(!current().groupConfig?.groupMemory, "remove entire multi-paragraph pin");
  useAppStore.setState({ messages: [user] });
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
