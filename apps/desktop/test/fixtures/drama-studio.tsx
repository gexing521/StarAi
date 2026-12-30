import { createRoot } from "react-dom/client";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { catalogs, flattenCatalog } from "@pi-desktop/i18n";
import { MAC_TRAFFIC_LIGHT_EDGE_DIP } from "@pi-desktop/shared";
import { AppShell } from "../../src/features/app/AppShell";
import { useAppStore } from "../../src/stores/app-store";
import { switchWorkPanelSession } from "../../src/stores/slices/work-panel-slice";
import { api } from "../../src/lib/api";
import "../../src/styles/globals.css";

const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const find = (selector: string) => document.querySelector<HTMLElement>(selector);
function check(value: unknown, message: string) {
  if (!value) throw Error(`${message}: ${document.body.innerText.slice(0, 580)}`);
}
async function until(condition: () => unknown, message: string) {
  const end = performance.now() + 4000;
  while (!condition() && performance.now() < end) await frame();
  check(condition(), message);
}
async function click(selector: string, text?: string) {
  const item = [...document.querySelectorAll<HTMLElement>(selector)].find(node => !text || node.textContent?.trim() === text);
  check(item && !item.matches(":disabled"), `not clickable: ${selector} ${text ?? ""}`);
  item!.scrollIntoView({ block: "nearest", inline: "nearest" });
  await frame();
  const { x, y, width, height } = item!.getBoundingClientRect();
  check(width && height && item!.contains(document.elementFromPoint(x + width / 2, y + height / 2)), `covered: ${selector} ${x},${y}`);
  item!.click();
  await frame();
  await frame();
}
async function input(selector: string, value: string) {
  const field = find(selector)!;
  Object.getOwnPropertyDescriptor(field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await frame();
}
async function compose(value: string) {
  const editor = find('.composer-input[contenteditable="true"]')!;
  editor.focus();
  editor.textContent = value;
  editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
  await frame();
}

const names = ["月台上的来信", "最后一班列车进站", "手中的信封", "站台的倒影", "时刻表", "广播响起", "迎面而来的人", "乘客的背影", "车门打开", "她回头", "门缝里的光", "远去的车灯"];
const number = (index: number) => String(index + 1).padStart(3, "0");

const dir = "剧集/EP01";
const nav = '[data-nav="drama"]';
const cards = ".oh-story-shot-card";
const submit = '.drama-review [type="submit"]';
const capture: { sessionId: string; content: string; studio?: typeof defaults }[] = [];
const defaults = { image: "gpt-image-2.6-sunburst", video: "minimax-h3", voice: "starai-doubao-seed-audio-1-5-reference", modelId: "gpt-6.3-astra" };
const custom = { image: "gpt-image-2.6-flare", video: "live-video", voice: "starai-doubao-seed-audio-1-5", modelId: "fixture-chat" };
async function settings(expected: typeof defaults, change?: typeof defaults) {
  await click(".studio-model-button");
  await until(() => find(".studio-models [name=video]")?.textContent?.includes("张参考图"), "no video limits");
  check(!find(".studio-models select"), "native model list");
  for (const key of Object.keys(expected) as (keyof typeof defaults)[]) {
    const trigger = `.studio-models [name='${key}']`;
    check(find(trigger)?.textContent?.includes(expected[key]), `wrong ${key}`);
    if (!change) continue;
    await click(trigger);
    check(!find('[data-model="minimax_h3_768p"]'), "retired model offered");
    if (key === "modelId") {
      const search = '.studio-models [role="combobox"]';
      check(document.activeElement === find(search) && find(".studio-channel"), "no channel search");
      const panel = find(".studio-models")!;
      const list = find('.studio-models [role="listbox"]')!;
      check(panel.offsetHeight < window.innerHeight && list.scrollHeight > list.clientHeight, "unbounded choices");
      await input(search, "Offline fixture-chat");
      check(document.querySelectorAll('[role="option"][data-model]').length === 1, "channel search failed");
      find(search)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await frame();
    } else await click(`.studio-models [data-model='${change[key]}']`);
    check(find(trigger)?.textContent?.includes(change[key]), "selection not reflected in draft");
  }
}
const projects: Record<string, Record<string, string>> = {
  a: {
    [`${dir}/剧本.md`]: "# EP01 · 末班列车\n## EP01-SC01 · 站台\n雨水落在站台边缘。",
    [`${dir}/分镜.md`]: names.map((name, i) => `## SHOT-${number(i)} · ${name}\n- 来源：EP01-SC01\n- 时长：4秒\n- 景别：中景，缓慢推近\n- 起点：林夏独自站在月台上，手里攥着一封旧信。\n- 终点：车头灯扫过她的脸，眼神停在信封上。\n- 关联资产：IMG-A\n### 首帧提示词\n> 站台薄雾，暖黄路灯，林夏的侧影。`).join("\n"),
    [`${dir}/图片提示词.md`]: "## IMG-A · 林夏\n- 核心提示词：灰蓝色风衣，手持信封",
    [`${dir}/视频提示词.md`]: names.map((name, i) => `## MOTION-${number(i)} · ${name}\n- 分镜：SHOT-${number(i)}\n- 核心提示词：镜头缓慢推进，雨水顺着站台屋檐流下。`).join("\n"),
    [`${dir}/制作成果/IMG-A-01.png`]: "design",
    [`${dir}/制作成果/SHOT-002-01.png`]: "train",
    "剧集/EP02/分镜.md": "## SHOT-001 · Lake\n- 时长：6秒",
  },
  b: {},
};
const sessions = ["a", "b"].map(id => ({ id, title: "画布创作", projectPath: `/${id}`, messageCount: 3,
  mode: "agent", permissionMode: "auto", providerId: "fixture", modelId: "fixture-chat" }));
function switchTo(sessionId: string) {
  useAppStore.setState(s => ({ ...switchWorkPanelSession(s, sessionId), activeSessionId: sessionId,
    activeProjectPath: `/${sessionId}`, workspace: { path: `/${sessionId}`, name: sessionId }, retainedSessionIds: [sessionId],
    messages: [{ id: "intro", role: "assistant", sessionId, content: "选中分镜后，可以直接告诉我想改什么。", createdAt: Date.now() }], isRunning: false }));
}
function finish() {
  useAppStore.setState({ isRunning: false, runningSessions: {}, latestTurnResults: {
    a: { status: "succeeded", turnId: `a-${capture.length}`, finishedAt: Date.now() },
  } });
}

async function run() {
  await i18n.use(initReactI18next).init({ lng: "zh-CN", keySeparator: false,
    resources: Object.fromEntries(Object.entries(catalogs).map(([locale, catalog]) =>
      [locale, { translation: flattenCatalog(catalog) }])) });
  Object.assign(window, { piDesktop: { platform: "darwin", invoke: async () => ({ ok: true, data: { plans: [], todos: [], tasks: [], pages: [], models: [], plugins: [], themes: [] } }), on: () => () => {} } });
  const bridge = (window as unknown as { canvasBridge: { view: typeof api.workbenchView; bind: typeof api.workbenchBind;
    generate: typeof api.workbenchGenerate; cancel: typeof api.workbenchCancel; settled: typeof api.workbenchSettled;
    create: typeof api.createSession; rename: typeof api.renameSession; remove: typeof api.deleteSession;
    list: typeof api.listSessions; on: typeof window.piDesktop.on } }).canvasBridge;
  const saved = { createSession: api.createSession, deriveSessionTitle: api.deriveSessionTitle, renameSession: api.renameSession,
    deleteSession: api.deleteSession, listSessions: api.listSessions };
  window.piDesktop.on = bridge.on;
  api.workbenchView = bridge.view;
  api.workbenchBind = bridge.bind;
  api.createSession = bridge.create;
  api.renameSession = bridge.rename;
  api.deleteSession = bridge.remove;
  api.listSessions = async () => ({ sessions: [...(await bridge.list()).sessions, ...sessions] });
  api.getSession = async id => ({ session: { ...useAppStore.getState().sessions.find(row => row.id === id)!,
    messages: id === "a" ? [{ id: "intro", role: "assistant", sessionId: id, content: "选中分镜后，可以直接告诉我想改什么。", createdAt: new Date().toISOString() }] : [] } });
  api.pendingInteractive = async () => ({ asks: [], permissions: [] });
  api.deriveSessionTitle = async () => ({ updated: false });
  localStorage.setItem("starai.studio.workspaces.v1", JSON.stringify([{ path: "/a", sessionId: "a" }, { path: "/b", sessionId: "b" }]));
  api.pickProjectFolders = async () => { throw Error("Unexpected native picker"); };
  api.studioVideoModels = async () => ["minimax-h3", "live-video"].map(model => ({ model, min_images: 0, max_images: 9,
    min_seconds: 1, max_seconds: 30, default_seconds: 5, max_audio: 3, max_videos: 0, ratios: ["16:9", "9:16"], resolutions: ["768p"] }));
  let reads = 0;
  let denied = false;
  let hold: Promise<void> | undefined;
  api.fsList = async (dir = "", sessionId) => {
    reads++;
    if (denied) throw Error("access denied");
    const prefix = dir ? dir + "/" : "";
    const entries = new Map();
    for (const path of Object.keys(projects[sessionId!])) {
      if (!path.startsWith(prefix)) continue;
      const [name, sub] = path.slice(prefix.length).split("/");
      entries.set(name, { name, kind: sub ? "dir" : "file", size: 128 });
    }
    return { entries: [...entries.values()] };
  };
  api.fsRead = async (path, _, sessionId) => {
    const content = projects[sessionId!][path];
    if (hold) await hold;
    return { kind: "text", content, size: content.length };
  };
  api.fsReadImagePreview = async (path, _, __, sessionId) => {
    check(sessionId === "a" && projects.a[path], "wrong preview owner");
    return { kind: "image", dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" };
  };
  api.listPluginViews = async () => [];
  api.browserGetPages = async () => [];
  api.getTodos = async sessionId => ({ sessionId, revision: 0, todos: [] });
  api.prompt = async request => { capture.push(request); };
  useAppStore.setState({ sessions, page: "chat", ready: true, bootstrap: async () => {}, workPanelWidth: 360,
    openProjects: [{ name: "A", path: "/a" }, { name: "B", path: "/b" }],
    providers: [{ id: "fixture", name: "Offline", enabled: true, authKind: "none", models: ["fixture-chat", "gpt-6.3-astra",
      ...Array.from({ length: 45 }, (_, i) => `test-${i}`)].map(id => ({ id, name: id, thinkingLevels: id === "fixture-chat" ? ["off"] : ["low", "high"] })) }] });
  switchTo("a");
  const root = createRoot(find("#root")!, { onUncaughtError: (error, info) => { document.body.innerText = String(error) + info.componentStack; } });
  document.documentElement.style.setProperty("--ds-traffic-light-edge", `${MAC_TRAFFIC_LIGHT_EDGE_DIP}px`);
  root.render(<AppShell />);
  await until(() => find(nav) && find(".composer-input") && !find(".is-booting"), "no sidebar entry");
  check(find(nav)?.innerText.trim() === "无限画布" && find(nav)?.previousElementSibling?.matches('[data-nav="plugins"]'), "canvas label or order");
  check(!find(".infinite-canvas iframe"), "workbench loaded before first visit");
  await click(nav);
  const guest = ".infinite-canvas iframe";
  await until(() => find(guest) && !find(".canvas-splash"), "workbench did not load");
  const iframe = find(guest) as HTMLIFrameElement;
  check(iframe.clientWidth > 850 && iframe.clientHeight > 630, "library clipped");
  check(!iframe.contentDocument && !find(".studio-picker") && !find(".composer-input"), "library leaked a chat or preload");
  check(find(".canvas-library-guide")?.innerText.includes("新建画布") && !useAppStore.getState().activeSessionId, "no library guide");
  check(reads === 0 && !capture.length && !useAppStore.getState().workPanelOpen, "unrequested studio session");
  await click(nav);
  await until(() => find(".composer-input") && iframe.clientWidth === 0, "did not return to chat");
  check(useAppStore.getState().activeSessionId === "a", "ordinary session not restored");
  await click(nav);
  await until(() => find(guest) && !find(".canvas-splash"), "library did not reopen");
  const exercise = Promise.withResolvers<void>();
  Object.assign(window, {
    workbenchComplete: exercise.resolve,
    switchWorkspace: (id: string | null) => {
      if (id) switchTo(id);
      else useAppStore.setState({ activeProjectPath: null, workspace: null, activeSessionId: undefined });
    },
    checkWorkspace: (path: string | null) => {
      const state = useAppStore.getState();
      check((state.workspace?.path ?? null) === path && state.openProjects.map(p => p.path).join() === "/a,/b",
        "canvas changed ordinary projects");
    },
    activeChat: () => useAppStore.getState().activeSessionId,
    setBoardRunning: (id: string, running: boolean) => useAppStore.setState(state => ({
      runningSessions: { ...state.runningSessions, [id]: running },
      isRunning: state.activeSessionId === id ? running : state.isRunning,
    })),
    checkChat: async () => {
      const state = useAppStore.getState();
      check(state.activeSessionId === "board-chat-1" && !capture.length, "wrong owner or example sent automatically");
      check(!find('[data-sidebar-session-row^="board-chat-"]'), "board session appeared in project");
      check(!find(".canvas-agent-header select"), "native chat selector still mounted");
      await click(".canvas-history-trigger", "历史会话");
      check(find('.canvas-rename-chat[aria-label^="重命名会话"]') && find('.canvas-delete-chat[aria-label^="删除会话"]'), "missing board conversation actions");
      const confirm = '.canvas-chat-dialog [type="submit"]';
      await click(".canvas-rename-chat");
      await input(".canvas-chat-dialog input", "   ");
      check(find(confirm)?.matches(":disabled"), "empty board chat title accepted");
      await input(".canvas-chat-dialog input", "  夏日海报  ");
      await click(confirm);
      await until(() => find(".canvas-chat-title")?.textContent?.endsWith("夏日海报"), "renamed chat not selected");
      check((await api.listSessions()).sessions.find(row => row.id === "board-chat-1")?.title === "夏日海报", "name not persisted");
      check(find(".composer-input")?.textContent?.includes("夏日海报"), "rename cleared the draft");
      await click(".canvas-delete-chat");
      check(find(".canvas-chat-dialog")?.textContent?.includes("夏日海报"), "delete target not identified");
      await click('.canvas-chat-dialog [type="button"]');
      check(useAppStore.getState().canvasConnectedId === "board-chat-1", "cancel disconnected the active chat");
      useAppStore.setState({ runningSessions: { "board-chat-1": true } });
      await frame();
      check(find(".canvas-delete-chat:disabled") && find(".canvas-rename-chat:disabled"), "running chat can be changed");
      useAppStore.setState({ runningSessions: {} });
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await frame();
      check(!find(".canvas-history-panel") && document.activeElement === find(".canvas-history-trigger"), "history did not dismiss");
      const refreshSessions = state.refreshSessions;
      useAppStore.setState({ refreshSessions: async () => {} });
      check(await state.sendPrompt("Add a note here"), "board message rejected");
      const request = capture.pop();
      check(request?.sessionId === "board-chat-1" && request.viewingSessionId === request.sessionId, "wrong prompt identity");
      useAppStore.setState({ refreshSessions, isRunning: false, runningSessions: {} });
    },
    checkDeleteChat: async () => {
      const state = useAppStore.getState;
      const board = state().canvasTarget;
      const confirm = '.canvas-chat-dialog [type="submit"]';
      check(board && state().canvasConnectedId === "board-chat-2", "wrong owner before deletion");
      await click(".canvas-history-trigger");
      check(find('[aria-current="true"][data-canvas-session="board-chat-2"]'), "active chat missing");
      await click('.canvas-history-item[data-active="true"] .canvas-delete-chat');
      api.deleteSession = async () => { throw Error("Host rejected deletion"); };
      await click(confirm);
      check(find('.canvas-chat-dialog [role="alert"]') && state().canvasConnectedId === "board-chat-2", "failed deletion lost chat");
      api.deleteSession = bridge.remove;
      await click(confirm);
      await until(() => state().canvasConnectedId === "board-chat-1", "remaining chat not rebound");
      check(find(".canvas-chat-title")?.textContent?.endsWith("夏日海报"), "rename lost after refresh");
      await click(".canvas-history-trigger");
      await click(".canvas-delete-chat");
      await click(confirm);
      await until(() => state().canvasConnectedId === "board-chat-4", "empty board chat not replaced");
      const rows = (await api.listSessions()).sessions;
      check(state().canvasTarget === board && rows.filter(row => row.canvasId === board?.canvasId).length === 1 &&
        rows.some(row => row.id === "board-chat-3") && rows.some(row => row.id === "a"), "deletion crossed board or chat boundaries");
      check(!find(".composer-input")?.textContent?.trim() && !capture.length, "new empty chat reused content");

      await compose("Keep this draft");
      for (let i = 0; i < 6; i++) {
        await api.createSession({ canvasId: board!.canvasId,
          mode: "agent", title: i ? "Scene " + i : "新建任务" });
      }
      await state().refreshSessions();
      await click(".canvas-history-trigger");
      const search = ".canvas-history-search input";
      const titles = Array.from(document.querySelectorAll(".canvas-chat-link strong"), row => row.textContent);
      check(titles.length === 7 && new Set(titles).size === 7, "indistinguishable empty chats");
      await input(search, "missing");
      check(find('.canvas-history-panel [role="status"]') && !find(".canvas-chat-link"), "missing search feedback");
      await input(search, "scene 3");
      check(document.querySelectorAll(".canvas-chat-link").length === 1, "chat search did not filter");
      await click(".canvas-rename-chat");
      await input(".canvas-chat-dialog input", "Evening shot");
      await click(confirm);
      await until(() => !find(".canvas-chat-dialog"), "inactive rename did not finish");
      await input(search, "evening");
      check(find(".canvas-chat-link")?.textContent?.includes("Evening shot"), "inactive rename lost");
      await click(".canvas-delete-chat");
      await click(confirm);
      await until(() => !find(".canvas-chat-dialog") && !find(".canvas-chat-link"), "inactive deletion failed");
      check(state().canvasConnectedId === "board-chat-4" && find(".composer-input")?.textContent?.includes("Keep this draft"),
        "managing another chat lost the active chat or draft");
      find(".canvas-chat-title")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      await frame();
      check(!find(".canvas-history-panel"), "outside click left history open");
    },
    setFixtureTheme: (theme: "light" | "dark" | "system") => {
      const settings = useAppStore.getState().settings;
      useAppStore.setState({ settings: { defaultMode: "agent", enterToSend: true, onboardingDismissed: true, ...settings, theme } });
    },
  });
  api.workbenchGenerate = bridge.generate;
  api.workbenchCancel = bridge.cancel;
  api.workbenchSettled = bridge.settled;
  await exercise.promise;
  Object.assign(api, saved);
  await click(".close-canvas");
  await until(() => useAppStore.getState().activeSessionId === "a", "chat not restored");
  useAppStore.setState({ sessions });
  await click(nav);
  await click(".open-episode-studio");
  await click('.studio-picker [type="submit"]');
  await until(() => find(".oh-drama-overview"), "no overview");
  await click(".studio-folder-button");
  await click(".studio-picker .studio-cancel");
  check(find(".oh-drama-overview"), "folder cancel lost the active workspace");
  await settings(defaults);
  check(find('.studio-effort [aria-checked="true"]')?.textContent === "high", "wrong initial effort");
  await click('.studio-effort [role="radio"]', "low");
  await click('.studio-models [type="submit"]');
  await settings(defaults, custom);
  check(!find('.studio-effort [role="radio"]') && find('.studio-effort')?.innerText.includes("不支持"), "off-only model offered reasoning");
  await click(".studio-models .studio-cancel");
  await settings(defaults);
  check(find('.studio-effort [aria-checked="true"]')?.textContent === "low", "cancel changed reasoning");
  await click(".studio-models .studio-cancel");
  check(find(".work-panel-tab-label")?.innerText.trim() === "漫剧工作台", "wrong title");
  await until(() => find(".drama-studio")!.clientWidth >= 850, "artwork is not primary");
  const lead = find(".window-chrome-row .titlebar-nav")!.getBoundingClientRect();
  check(lead.left >= MAC_TRAFFIC_LIGHT_EDGE_DIP && lead.right < find(".work-panel-tab-button")!.getBoundingClientRect().left, "window controls overlap");
  check(find(".main-pane")!.getBoundingClientRect().left >= 850, "conversation is not on the right");
  await click("#drama-shots");
  check(document.querySelectorAll(cards).length === 12, "shot count");
  const bottom = find("#drama-board")!.getBoundingClientRect().bottom;
  check([...document.querySelectorAll(cards)].filter(el => el.getBoundingClientRect().bottom <= bottom).length >= 6, "contact sheet too sparse");
  const shot7 = `${cards}:nth-child(7)`;
  await compose("Use a six-second close-up");
  await click(shot7);
  check(find(".studio-shot-chip")?.textContent?.includes(names[6]), "missing context");
  await click(".studio-shot-chip button");
  check(!find(".studio-shot-chip") && find(".composer-input")?.textContent === "Use a six-second close-up", "draft overwritten");
  await click(".studio-toggle");
  check(!find(".main-pane")!.clientWidth, "chat did not collapse");
  useAppStore.setState({ pendingPermissions: { a: [{ sessionId: "a", requestId: "test", toolName: "Read", input: { path: "test.md" }, description: "Read test.md" }] } });
  await until(() => find(".main-pane")!.clientWidth > 310 && find(".studio-toggle:disabled"), "hidden permission request");
  useAppStore.setState({ pendingPermissions: {} });
  await frame();
  await click(`${shot7} .oh-story-card-actions button`, "修改镜头");
  check(!find(".drama-review") && document.activeElement === find(".composer-input") && find(".studio-shot-chip")?.innerText.includes("07"), "edit did not focus composer");
  await click(".composer-toolbar .send-btn");
  check(capture.length === 1 && capture[0].sessionId === "a" && capture[0].content.includes("SHOT-007")
    && capture[0].content.includes("six-second") && capture[0].content.includes("IMG-A-01.png") && !capture[0].content.includes("SHOT-002") && !find(".studio-shot-chip"), "revision target");
  check(capture[0].studio?.modelId === defaults.modelId && capture[0].studio.video === defaults.video, "revision lost its studio binding");
  await until(() => find(".studio-message")?.innerText.includes("six-second") && !find(".studio-message")?.innerText.includes("Re-read"), "revision not summarized");
  projects.a[`${dir}/分镜.md`] = projects.a[`${dir}/分镜.md`].replace(/(SHOT-007[^#]*?)4秒/, "$16秒");
  finish();
  await until(() => find(`${shot7} header`)?.innerText.includes("6"), "revision not reflected");
  await click(`${cards} .oh-story-card-actions button`, "生成关键帧");
  check(capture.length === 1 && find(".drama-review")?.innerText.includes("IMG-A-01.png"), "approval or reference missing");
  await click('.drama-review [type="button"]');
  check(capture.length === 1 && !find(".drama-review"), "cancel sent a prompt");
  await settings(defaults, custom);
  await click('.studio-models [type="submit"]');
  await click(`${cards} .oh-story-card-actions button`, "生成关键帧");
  await click(submit);
  const request = capture[1];
  check(capture.length === 2 && request.sessionId === "a" && request.content.includes("GenerateImages"), "wrong generation owner");
  check(request.studio?.image === custom.image && request.studio?.modelId === custom.modelId && request.content.includes(custom.image), "render ignored saved models");
  const stem = /"outputStem": "([^"]+)"/.exec(request.content)?.[1];
  check(stem?.startsWith(`${dir}/制作成果/SHOT-001-`), "wrong output stem");
  await until(() => find('.oh-story-shot-card [data-status="running"]') && find("#drama-tasks sup")?.innerText === "1", "job did not stay on shot");
  projects.a[`${stem}.png`] = "result";
  finish();
  await until(() => find('.oh-story-shot-card [data-status="succeeded"]') && !find("#drama-tasks sup"), "missing in-place result");
  await click("#drama-tasks");
  await until(() => find('.oh-story-task-board [data-status="succeeded"]'), "render not reconciled");
  await click("#drama-shots");
  find(cards)!.scrollIntoView({ block: "nearest" });
  await until(() => find(`${cards} img[src^="data:image"]`), "no scoped preview");
  await click("#drama-assets");
  check(find(".oh-story-asset-card")?.innerText.includes("林夏"), "design missing");
  await click("#drama-canvas");
  check(find(".oh-story-canvas-viewport")!.clientHeight > 180 && document.querySelectorAll(".oh-story-canvas-node").length >= 3, "canvas missing");
  await until(() => find(".oh-canvas-zoom-readout")?.innerText === "100%", "unreadable initial canvas");
  await click(".oh-story-canvas-controls button", "适应全部");
  check(find(".oh-canvas-zoom-readout")?.innerText !== "100%", "no overview");
  await click(".oh-story-canvas-controls button", "聚焦当前");
  check(find(".oh-canvas-zoom-readout")?.innerText === "100%", "focus not restored");
  for (let i = 2; i < names.length; i++) projects.a[`${dir}/制作成果/SHOT-${number(i)}-01.png`] = "frame";
  await click(".drama-toolbar button");
  projects.a[`${dir}/制作成果/SHOT-007-02.png`] = "alternate";
  await click(".drama-toolbar button");
  await click("#drama-shots");
  await click(shot7);
  await click(`${shot7} .oh-story-version-strip button:first-child`);
  await click("#drama-sequence");
  await click(".oh-story-sequence-summary button");
  check(find(".drama-review")?.textContent?.includes(`${stem}.png`), "cut omitted selected source");
  await click('.drama-review [type="button"]');
  await click('[data-shot-id="SHOT-001"] .oh-story-sequence-move button:last-child');
  const firstShot = () => find("li[data-shot-id]")?.dataset.shotId;
  check(firstShot() === "SHOT-002", "cut not reordered");
  await click(".work-panel-tab-close");
  await until(() => find(nav) && !find(".studio-layout"), "sidebar did not return");
  check(!find(".studio-shot-chip") && useAppStore.getState().workPanelWidth === 360, "normal chat changed");
  check(useAppStore.getState().sessions[0].modelId === "fixture-chat", "changed session binding");
  await compose("Just a chat message");
  await click(".composer-toolbar .send-btn");
  check(capture[2]?.content === "Just a chat message" && !capture[2]?.studio, "canvas models leaked into chat");
  finish();
  await click(nav);
  await click(".open-episode-studio");
  await click('.studio-picker [type="submit"]');
  await until(() => find(".studio-model-button"), "no models after reopen");
  await settings(custom);
  await click(".studio-models .studio-reset");
  await click('.studio-models [type="submit"]');
  await settings(defaults);
  await click(".studio-models .studio-cancel");
  await until(() => firstShot() === "SHOT-002", "lost cut on reopen");
  check(!find(".studio-shot-chip"), "stale composer attachment on restore");
  await click("#drama-tasks");
  await until(() => find('.oh-story-task-board [data-status="succeeded"]'), "lost job on reopen");
  await click("#drama-shots");
  check(find(`${shot7} .oh-story-version-strip button:first-child[data-selected]`), "lost selection on reopen");
  await click(`${cards} .oh-story-card-actions button`, "生成视频");
  check(find(".studio-reviewed-model")?.innerText === defaults.video && !find(".drama-review")?.textContent?.includes("minimax_h3_768p"), "wrong H3 route");
  await click('.drama-review [type="button"]');
  await click(".studio-voice-button");
  await input(".studio-voice textarea", "The last train.");
  check(find('.studio-voice [type="submit"]:disabled'), "reference required");
  const voice = find(".studio-voice select") as HTMLSelectElement;
  voice.value = `${dir}/制作成果/IMG-A-01.png`;
  voice.dispatchEvent(new Event("change", { bubbles: true }));
  await frame();
  await click('.studio-voice [type="submit"]');
  await until(() => find(".drama-review pre"), `no voice review: ${find('.drama-feedback')?.textContent}`);
  const voiceReview = find(".drama-review pre")!.textContent;
  check(find(".studio-reviewed-model")?.textContent === defaults.voice && voiceReview?.includes('"image":'), `voice model or image missing: ${voiceReview?.slice(-440)}`);
  await click('.drama-review [type="button"]');
  await settings(defaults, custom);
  await click('.studio-models [type="submit"]');
  await click(shot7);
  const select = find(".drama-toolbar select") as HTMLSelectElement;
  select.value = "剧集/EP02";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await until(() => find(".oh-drama-overview") && find(".drama-studio")?.innerText.includes("Lake"), "episode not switched");
  check(!find(".drama-studio")?.innerText.includes("林夏") && !find(".studio-shot-chip"), "cross-episode context");
  let release!: () => void;
  hold = new Promise(resolve => { release = resolve; });
  await click(".drama-toolbar button");
  switchTo("b");
  await until(() => find(nav), "sidebar not restored");
  await click(nav);
  await click(".open-episode-studio");
  await click('.studio-picker [type="submit"]');
  release();
  hold = undefined;
  await until(() => find(".drama-start"), "empty project not shown");
  check(!find(".drama-studio")?.innerText.includes("Lake") && !find(".studio-shot-chip"), "stale project result");
  await input(".drama-start textarea", "A new story");
  await click('.drama-start [type="submit"]');
  check(capture[3]?.sessionId === "b" && capture[3].content.includes("A new story") && capture[3].studio?.modelId === defaults.modelId, "creation session or model");
  switchTo("a");
  await until(() => find(".oh-drama-overview"), "session view not restored");
  check(find(".studio-composer-model")?.innerText === custom.modelId, "workspace binding lost on session change");
  denied = true;
  await click(".drama-toolbar button");
  await until(() => find('.drama-feedback[role="alert"]'), "no read error");
  check(!find(".oh-drama-overview"), "stale data after denial");
  const before = reads;
  useAppStore.setState({ sessions: [{ ...sessions[0], capabilities: { canUseLocalTools: false } }, sessions[1]] });
  await frame();
  check(!find(".drama-studio") && reads === before, "local capability ignored");
  await click(".work-panel-tab-close");
  check(!useAppStore.getState().workPanelTabs.length, "tab not closed");
  root.unmount();
  return true;
}
Object.assign(window, { studioTest: run() });
