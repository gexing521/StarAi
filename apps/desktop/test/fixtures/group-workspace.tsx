import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { catalogs, flattenCatalog } from "@pi-desktop/i18n";
import { IPC, MAX_GROUP_GOAL_LENGTH, type AgentPromptAttachment, type GroupGoalPlan } from "@pi-desktop/shared";
import { GroupCreateDialog } from "../../src/features/chat/group/GroupCreateDialog";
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

// Exercise the legacy dialog in isolation, never through production navigation.
function LegacyCreationFixture() {
  const [open, setOpen] = useState(false);
  return <>
    <button id="fixture-open-dialog" onClick={() => setOpen(true)}>Open fixture</button>
    {open && <GroupCreateDialog onClose={() => setOpen(false)} />}
  </>;
}
const newGroup = "#fixture-open-dialog";
const launch = 'dialog [type="submit"]';
const preview = 'dialog .group-goal-preview';
const cancel = 'dialog .group-create-cancel';
const projectSelector = "dialog .group-create-project select";
async function selectGroupProject(path: string) {
  const project = hit(projectSelector) as HTMLSelectElement;
  project.value = path;
  check(!project.disabled && project.value === path, `project available: ${path}`);
  project.dispatchEvent(new Event("change", { bubbles: true }));
  await paint();
}
const switchTo = (view: "goal" | "templates" | "manual") =>
  click(`dialog .settings-segment button:nth-child(${["goal", "templates", "manual"].indexOf(view) + 1})`);

async function typeGoal(text: string) {
  const field = hit('dialog[data-view="goal"] textarea');
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await paint();
}

async function checkGoalCreation() {
  const goal = "Compare three services.\nRecommend one for a small team.";
  const plan: GroupGoalPlan = { leaderId: "member-0", tasks: [
    { id: "t1", title: "Research options", assignee: "member-1", dependsOn: [], outputs: ["notes.md"] },
    { id: "t2", title: "Compare services", assignee: "member-2", dependsOn: ["t1"], outputs: [] },
  ] };
  const proposal: { plan: GroupGoalPlan; eligibleIds: string[]; ownerIdsByTask?: string[][] } =
    { plan, eligibleIds: ["member-0", "member-1", "member-2", "member-3"] };
  const plans: Array<{ goal: string; projectPath?: string; requestId: string; inputTypes?: string[] }> = [];
  const cancelled: string[] = [];
  const sent: Array<{ sessionId: string; text: string; goalPlan: GroupGoalPlan; attachments?: AgentPromptAttachment[] }> = [];
  const created: Parameters<typeof api.createSession>[0][] = [];
  const originalCreate = api.createSession;
  const originalInvoke = window.piDesktop.invoke;
  let finishPlan: (errorCode?: string) => void;
  let failCreate = false;
  let failSend = false;
  let sendCode = "UNAVAILABLE";
  api.createSession = async (params) => {
    if (failCreate) throw new Error("Private storage error");
    created.push(params);
    return originalCreate(params);
  };
  Object.assign(window.piDesktop, { invoke: async (channel: string, payload: typeof plans[number] & typeof sent[number]) => {
    if (channel === IPC.invoke.groupPlanGoal) {
      plans.push(payload);
      return new Promise(resolve => {
        finishPlan = (code) => resolve(code ? { ok: false, error: { code, message: "Private planner error" } }
          : { ok: true, data: proposal });
      });
    }
    if (channel === IPC.invoke.groupCancelGoal) {
      cancelled.push(payload.requestId);
      return { ok: true, data: { ok: true } };
    }
    if (channel === IPC.invoke.groupSend) {
      sent.push(payload);
      return failSend ? { ok: false, error: { code: sendCode, message: "Private send error" } }
        : { ok: true, data: { ok: true, runId: "mock", userMessageId: "first" } };
    }
    return originalInvoke(channel, payload);
  } });
  const employees = useEmployeesStore.getState().employees;
  useEmployeesStore.setState({ employees: employees.slice(0, 1) });
  useAppStore.setState({ activeProjectPath: "/demo", openProjectPaths: ["/demo", "/other", "/old", "remote-project:remote"],
    openProjects: [{ path: "/demo", name: "Demo" }, { path: "/other", name: "Other" }], projectMeta: { "/old": { archived: true } } });
  await click(newGroup);
  check(find('dialog[data-view="goal"] textarea') && !find("dialog .starter-team-card"), "goal first");
  const project = hit(projectSelector) as HTMLSelectElement;
  check(project.value === "/demo" && project.options.length === 3 && project.selectedOptions[0].text.includes("Demo"), "current local project and temporary option");
  check(find("dialog [role=alert]") && hit("dialog .group-install-starters") && !plans.length, "starter recovery before planning");
  useEmployeesStore.setState({ employees });
  await paint();
  check(find(launch).matches(":disabled") && find(preview).matches(":disabled") &&
    (find("dialog textarea") as HTMLTextAreaElement).maxLength === MAX_GROUP_GOAL_LENGTH, "bounded empty goal");
  await typeGoal(goal);
  await click(launch);
  (find("dialog form") as HTMLFormElement).requestSubmit();
  check(plans.length === 1 && plans[0].goal === goal && plans[0].projectPath === "/demo" &&
    /^[a-f0-9-]{36}$/.test(plans[0].requestId) && !created.length, "one project-bound planning request");
  await click(cancel);
  finishPlan();
  await paint();
  check(!find("dialog") && cancelled.join() === plans[0].requestId && !created.length && !sent.length, "cancel discards late launch");

  await click(newGroup);
  await typeGoal(goal);
  await click(launch);
  const finishStale = finishPlan;
  await typeGoal("Different goal");
  await click(preview);
  finishStale();
  await paint();
  check(cancelled.at(-1) === plans[1].requestId && !created.length && !find(".group-goal-plan"), "stale goal ignored");
  useAppStore.setState({ activeProjectPath: "/other" });
  finishPlan();
  await paint();
  check(cancelled.at(-1) === plans[2].requestId && !find(".group-goal-plan"), "project switch cancels planning");
  for (const code of ["MODEL_NOT_CONFIGURED", "PROVIDER_ERROR", "PROVIDER_RATE_LIMITED", "WORKSPACE_REQUIRED", "TIMEOUT",
    "GROUP_GOAL_NEEDS_ENGINEER", "GROUP_GOAL_PLAN_INVALID", "INVALID_ARGUMENT", "NOT_FOUND"]) {
    await click(preview);
    finishPlan(code);
    await paint();
    const alert = find("dialog [role=alert]");
    check(alert && !/Private|groupChat\./.test(alert.innerText) && !created.length, `localized ${code}`);
    if (code === "WORKSPACE_REQUIRED") check(alert.innerText.includes("项目"), "workspace guidance");
    if (code === "GROUP_GOAL_NEEDS_ENGINEER") check(alert.innerText.includes("工程师") && find(".group-goal-setup"), "engineer recovery");
    if (code === "GROUP_GOAL_PLAN_INVALID") check(alert.innerText.includes("自动修正"), "planner correction exhausted");
    if (code === "TIMEOUT") check(alert.innerText.includes("超时"), "timeout guidance");
    if (code === "PROVIDER_ERROR") check(alert.innerText.includes("模型"), "provider guidance");
    if (code === "PROVIDER_RATE_LIMITED") check(alert.innerText.includes("频繁"), "rate limit guidance");
  }
  hit("dialog .group-install-starters");
  await typeGoal(goal);
  await click(preview);
  finishPlan();
  await paint();
  check(!created.length && !sent.length && !find(".group-goal-storage") && find(".group-goal-plan").innerText.includes("notes.md") &&
    find(".group-goal-plan").innerText.includes(i18n.t("groupChat.goal.after", { steps: "1" })), "preview shows dependencies and outputs only");
  useAppStore.setState({ activeProjectPath: "/demo" });
  await paint();
  check(!find(".group-goal-plan"), "old project preview discarded");
  await click(launch);
  const pendingId = plans.at(-1)?.requestId;
  await selectGroupProject("/other");
  finishPlan();
  await paint();
  check(cancelled.at(-1) === pendingId && !created.length && !sent.length && !find(".group-goal-plan"), "local selection cancels late launch");
  await click(preview);
  finishPlan();
  await paint();
  check(plans.at(-1)?.projectPath === "/other" && useAppStore.getState().activeProjectPath === "/demo", "preview stays scoped to dialog");
  await selectGroupProject("");
  check(!find(".group-goal-plan") && (find("dialog textarea") as HTMLTextAreaElement).value === goal, "replace project, not goal");
  await switchTo("templates");
  check((find(projectSelector) as HTMLSelectElement).value === "", "explicit temporary choice retained");
  await switchTo("goal");
  await selectGroupProject("/other");
  await click(preview);
  finishPlan();
  await paint();
  for (const locale of Object.keys(catalogs)) {
    await i18n.changeLanguage(locale);
    await paint();
    const body = find(".group-create-body");
    check(!find("dialog").innerText.includes("groupChat.") && body.scrollWidth <= body.clientWidth && hit(launch), `preview layout ${locale}`);
  }
  await i18n.changeLanguage("zh-CN");
  await paint();
  const selects = [...document.querySelectorAll<HTMLSelectElement>(".group-goal-plan select")];
  check(selects.length === 3 && selects.every(el => !el.querySelector('[value="member-4"]')), "only eligible experts");
  async function choose(index: number, id: string) {
    selects[index].value = id;
    selects[index].dispatchEvent(new Event("change", { bubbles: true }));
    await paint();
  }
  await choose(0, "member-2");
  await choose(2, "member-2");
  check(find(launch).matches(":disabled") && find("dialog [role=alert]"), "self-review blocked");
  await choose(2, "member-3");
  const count = plans.length;
  failCreate = true;
  await click(launch);
  check(find("dialog [role=alert]") && !created.length && !sent.length, "failed creation retains the edited plan");
  failCreate = false;
  failSend = true;
  hit(launch).click();
  (find("dialog form") as HTMLFormElement).requestSubmit();
  await paint();
  check(created.length === 1 && sent.length === 1 && !find("dialog [role=alert]").innerText.includes("Private"), "failed send after a single creation");
  check(find(projectSelector).matches(":disabled"), "retry remains bound to its original team");
  failSend = false;
  await click(launch);
  const config = created[0].groupConfig;
  check(!find("dialog") && plans.length === count && created.length === 1 && sent.length === 2 &&
    sent.every(s => s.sessionId === "test-group" && s.text === goal && s.goalPlan.leaderId === "member-3" &&
      s.goalPlan.tasks.length === 2 && s.goalPlan.tasks[0].assignee === "member-2"), "retry sends the edited proposal to the same team");
  check(created[0].projectPath === "/other" && config?.mode === "handoff" && config.maxRounds === 6 && config.continuousHandoff === false &&
    config.leaderId === "member-3" && config.memberIds.join() === "member-3,member-2", "bounded roster follows assignments");
  await click(newGroup);
  const originalPick = api.pickProjectFolders;
  api.pickProjectFolders = async () => ({ folders: ["/folder with spaces/art"] });
  await click("dialog .group-create-project button");
  check((find(projectSelector) as HTMLSelectElement).value === "/folder with spaces/art" &&
    useAppStore.getState().activeProjectPath === "/demo", "choosing a new directory does not switch workspace");
  api.pickProjectFolders = async () => ({ canceled: true, folders: [] });
  await click("dialog .group-create-project button");
  api.pickProjectFolders = originalPick;
  await typeGoal("画个鸟");
  await click(launch);
  finishPlan();
  await paint();
  check(!find("dialog") && created.length === 2 && sent.length === 3 && sent[2].goalPlan.leaderId === "member-0" &&
    new Set(plans.map(p => p.requestId)).size === plans.length, "direct start uses a fresh proposal");
  check(plans.at(-1)?.projectPath === "/folder with spaces/art" && created[1].projectPath === plans.at(-1)?.projectPath &&
    sent[2].text === "画个鸟", "direct start uses picked folder, cancel leaves selection intact");
  await click(newGroup);
  await selectGroupProject("");
  await typeGoal("创建一个html， 用svg画一个 鹦鹉骑自行车");
  await click(preview);
  proposal.plan = { ...plan, tasks: [{ ...plan.tasks[0], title: "HTML with inline SVG", outputs: ["index.html"] }] };
  proposal.ownerIdsByTask = [["member-1"]];
  finishPlan();
  await paint();
  const htmlSelectors = [...document.querySelectorAll<HTMLSelectElement>(".group-goal-plan select")];
  check(!plans.at(-1)?.projectPath && created.length === 2 && find(".group-goal-plan").innerText.includes("index.html") &&
    find(".group-goal-storage").innerText.includes("下载"), "preview explains temporary delivery without creating a team");
  check(htmlSelectors.length === 2 && htmlSelectors[0].options.length === 1 && htmlSelectors[0].value === "member-1" &&
    htmlSelectors[1].options.length === 4, "only qualified owners for HTML, independent reviewer choices");
  failSend = true;
  sendCode = "GROUP_GOAL_STORAGE_UNAVAILABLE";
  const htmlPlanCount = plans.length;
  await click(launch);
  check(find("dialog [role=alert]").innerText.includes("保存目录") && created.length === 3, "specific storage recovery");
  failSend = false;
  sendCode = "UNAVAILABLE";
  await click(launch);
  check(!find("dialog") && plans.length === htmlPlanCount && created.length === 3 && !created[2].projectPath &&
    sent.at(-1)?.goalPlan.tasks[0].outputs[0] === "index.html", "retry retains temporary directory and team");
  proposal.plan = { ...plan, tasks: plan.tasks.map(task => ({ ...task, outputs: [] })) };
  delete proposal.ownerIdsByTask;

  const previousBridge = { getDroppedFilePath: api.getDroppedFilePath, getDroppedFileToken: api.getDroppedFileToken,
    importFiles: api.importFiles, pasteFiles: api.pasteFiles };
  const imports: string[] = [];
  let missingFile = false;
  Object.assign(api, {
    getDroppedFilePath: (file: File) => file.name.endsWith(".png") ? null : "/native/" + file.name,
    getDroppedFileToken: async (files: File[]) => files.map(file => file.name).join("|"),
    importFiles: async (session: string, token: string, reference: boolean) => {
      check(session === "test-group" && reference, "register native files against the new group only");
      imports.push(token);
      if (missingFile) throw Error("Private missing file");
      return { files: token.split("|").map(name => ({ name, kind: "file", path: "/native/" + name, localReference: "bound-" + name })) };
    },
    pasteFiles: async (session: string, files: Array<{ name: string; data: ArrayBuffer }>) => {
      check(session === "test-group" && files.length === 1 && files[0].data.byteLength === 3, "paste once for this group");
      imports.push("bitmap");
      return { files: files.map(({ name }) => ({ name, path: "/scratch/" + name, kind: "image" })) };
    },
  });
  const input = () => hit("dialog textarea") as HTMLTextAreaElement;
  const chips = () => Array.from(document.querySelectorAll("dialog .group-goal-files li span"), el => el.textContent);
  const transfer = (...names: string[]) => {
    const data = new DataTransfer();
    for (const name of names) data.items.add(new File(["ABC"], name));
    return data;
  };
  async function drop(dataTransfer: DataTransfer) {
    for (const type of ["dragover", "drop"]) {
      const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer });
      input().dispatchEvent(event);
      await paint();
      check(event.defaultPrevented && !!find(".group-goal-input.is-dragging") === (type === "dragover"), type + " handled");
    }
  }
  await click(newGroup);
  await selectGroupProject("");
  await typeGoal("画个鸟");
  await drop(transfer("bird clip.mp4", "brief.pdf"));
  await drop(transfer("brief.pdf"));
  check(chips().join() === "bird clip.mp4,brief.pdf" && input().value === "画个鸟", "drop and deduplicate without altering goal");
  await click(preview);
  const pending = plans.at(-1)!;
  const finishObsolete = finishPlan;
  const paste = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer("bird.png") });
  input().dispatchEvent(paste);
  await paint();
  finishObsolete();
  await paint();
  check(paste.defaultPrevented && !find(".group-goal-plan") && cancelled.includes(pending.requestId) &&
    chips().at(-1) === "bird.png", "pasted screenshot cancels stale planning");
  const plain = new DataTransfer();
  plain.setData("text/plain", "editable text");
  check(input().dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: plain })), "text paste untouched");
  await click(preview);
  finishPlan();
  await paint();
  check(plans.at(-1)?.inputTypes?.join() === "video,pdf,image" && !/bird|brief|native/.test(JSON.stringify(plans.at(-1))) &&
    !imports.length && created.length === 3, "preview sends only categories without importing or creating");
  await click(".group-goal-files li:nth-child(2) button");
  check(!find(".group-goal-plan") && chips().join() === "bird clip.mp4,bird.png", "removing a file invalidates the plan");
  const picker = find('dialog input[type="file"]') as HTMLInputElement;
  picker.files = transfer("brief.xlsx").files;
  picker.dispatchEvent(new Event("change", { bubbles: true }));
  await paint();
  check(chips().at(-1) === "brief.xlsx" && picker.value === "", "file picker adds and resets");
  await drop(transfer(...Array.from({ length: 18 }, (_, i) => i + ".txt")));
  check(chips().length === 3 && find("dialog [role=alert]").innerText.includes("20"), "count limit preserves current selection");
  await drop(transfer("brief.xlsx"));
  await click(preview);
  finishPlan();
  await paint();
  const planCount = plans.length;
  failSend = true;
  await click(launch);
  check(created.length === 4 && imports.join() === "bird clip.mp4|brief.xlsx,bitmap" &&
    sent.at(-1)?.attachments?.map(item => item.name).join() === chips().join(), "ordered mixed attachments on first send");
  failSend = false;
  await click(launch);
  check(!find("dialog") && imports.length === 2 && created.length === 4 && plans.length === planCount &&
    sent.at(-1)?.text === "画个鸟" && sent.at(-1)?.attachments?.[0].localReference === "bound-bird clip.mp4", "retry reuses bound files and team");
  await click(newGroup);
  await typeGoal("Compare options");
  await drop(transfer("missing.txt"));
  missingFile = true;
  const sentCount = sent.length;
  await click(launch);
  finishPlan();
  await paint();
  check(created.length === 5 && sent.length === sentCount && find("dialog [role=alert]").innerText.includes("读取"), "never send without a missing input");
  missingFile = false;
  await click(".group-goal-remove-file");
  await drop(transfer("available.txt"));
  await click(launch);
  check(!find("dialog") && created.length === 5 && sent.at(-1)?.attachments?.[0].name === "available.txt", "replace an unavailable file on the existing team");
  Object.assign(api, previousBridge);
  api.createSession = originalCreate;
  Object.assign(window.piDesktop, { invoke: originalInvoke });
  useAppStore.setState({ activeProjectPath: undefined, activeSessionId: undefined, openProjects: [], openProjectPaths: [], projectMeta: {}, sessions: [], retainedSessionIds: [] });
}

async function run() {
  await i18n.use(initReactI18next).init({ lng: "zh-CN", keySeparator: false,
    resources: Object.fromEntries(Object.entries(catalogs).map(([locale, catalog]) =>
      [locale, { translation: flattenCatalog(catalog) }])) });
  Object.assign(window, { piDesktop: { invoke: async () => ({ ok: true, data: { sessionId: "test-group", revision: 0, todos: [], tasks: [], plans: [] } }), on: () => () => {} } });
  const employees = Array.from({ length: 12 }, (_, i) => ({ id: `member-${i}`, displayName: `Member ${i}`,
    name: `member-${i}`, enabled: true, avatarTone: "indigo", avatarGlyph: "M", role: "Designer", knowledgeSources: [] }));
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
  check(find('[data-nav="new-task"]') && !find('[data-nav="employees"], [data-nav="new-group"]'), "retired destinations absent");
  flushSync(() => root.render(<LegacyCreationFixture />));
  await paint();
  await checkGoalCreation();
  created = undefined;
  flushSync(() => root.render(<GroupCreateDialog initialIds={["member-1"]} initialTitle="Draft" onClose={() => {}} />));
  await paint();
  check(find('dialog[data-view="manual"] .group-create-roster label:nth-child(2) :checked'), "directory preselection opens manual");
  flushSync(() => root.render(<LegacyCreationFixture />));
  await paint();
  useAppStore.setState({ openProjectPaths: ["/manual"] });
  await click(newGroup);
  await typeGoal("Goal draft");
  await switchTo("manual");
  await selectGroupProject("/manual");
  check(find("dialog").innerText.includes("团队负责人"), "missing guidance");
  await click(".group-create-roster label:first-child");
  await switchTo("templates");
  check(find("dialog .starter-team-card"), "missing templates after switching");
  await switchTo("goal");
  check((find("dialog textarea") as HTMLTextAreaElement).value === "Goal draft", "lost goal draft");
  await switchTo("manual");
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
  check(created.projectPath === "/manual", "manual group uses the dialog selection");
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
