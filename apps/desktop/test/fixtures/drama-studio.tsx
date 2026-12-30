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
  localStorage.setItem("starai.canvas.workspaces.v1", JSON.stringify([{ path: "/a", sessionId: "a" }, { path: "/b", sessionId: "b" }]));
  api.pickProjectFolders = async () => { throw Error("Unexpected native picker"); };
  const render = Promise.withResolvers<string>();
  const images: Parameters<typeof api.canvasImage>[0][] = [];
  const documents = new Map<string, Awaited<ReturnType<typeof api.canvasDocument>>>();
  api.canvasDocument = async ({ sessionId, document, revision }) => {
    const saved = documents.get(sessionId) ?? { revision: null };
    if (!document) return saved;
    check(revision === saved.revision, "stale write");
    const next = { document: structuredClone(document), revision: crypto.randomUUID() };
    documents.set(sessionId, next);
    return next;
  };
  let submitted = 0, stops = 0;
  const delayed = Promise.withResolvers<Awaited<ReturnType<typeof api.canvasAgent>>>();
  const canceled = Promise.withResolvers<Awaited<ReturnType<typeof api.canvasAgent>>>();
  const pair = Promise.withResolvers<Awaited<ReturnType<typeof api.canvasAgent>>>();
  const portraits: string[] = [];
  api.canvasStop = async () => {
    stops++;
    if (stops === 1) delayed.resolve({ reply: "", actions: [{ op: "remove", ids: ["sky"] }] });
    else canceled.reject(Object.assign(Error("Canceled"), { code: "TURN_ABORTED" }));
  };
  let lastAttachments: unknown[] | undefined;
  api.canvasImport = async ({ projectFiles, files }) => {
    if (projectFiles?.length) {
      return projectFiles.map(path => ({ kind: "text" as const, title: path.split("/").pop()!, text: projects.a[path] ?? "empty" }));
    }
    if (files?.length) {
      const path = `Canvas/image-1798534118369-${crypto.randomUUID()}.png`;
      projects.a[path] = "pasted";
      return [{ kind: "image" as const, title: files[0]!.name ?? "pasted.png", path }];
    }
    return [];
  };
  api.canvasAgent = async turn => {
    check(turn.sessionId === "a" && turn.models.providerId === "fixture" && !turn.nodes.some(n => "path" in n || "job" in n), "invalid context");
    check(turn.models.thinkingLevel === "low", "canvas effort did not reach the planner");
    if (turn.instruction === "按所附剧本拆镜") {
      lastAttachments = turn.attachments;
      return { reply: "**已读取剧本**：站台雨夜。", actions: [] };
    }
    if (turn.instruction === "feedback") return { reply: "Try a sunset.", actions: [] };
    if (turn.instruction === "wait") return delayed.promise;
    if (turn.instruction === "abort") return canceled.promise;
    if (turn.instruction === "invalid") throw Object.assign(Error("Invalid plan"), { code: "CANVAS_INVALID_PLAN" });
    if (turn.instruction === "limited") return { reply: "", actions: [
      { op: "generate", id: "limited", kind: "video", title: "Test", prompt: "Limited", sources: ["song", "yu"] },
    ] };
    if (turn.instruction === "生成一个帅哥和美女的古风人物三视图") return { reply: "", actions: [
      { op: "generate", id: "song", kind: "image", title: "松风公子", prompt: "Song" },
      { op: "generate", id: "yu", kind: "image", title: "玉兰佳人", prompt: "Yu" },
    ] };
    if (turn.instruction === "生成一段他俩打架的视频") {
      check(turn.selection.length === 0 && turn.nodes.slice(-2).every(n => n.status === "ready"), "wrong character context");
      return pair.promise;
    }
    if (turn.instruction === "shots") return { reply: "", actions: [
      { op: "create", id: "one", kind: "shot", title: "Arrival", text: "Station" },
      { op: "create", id: "two", kind: "shot", title: "Departure", text: "Train" },
      { op: "layout", ids: ["one", "two"], direction: "row" }, { op: "connect", from: "one", to: "two" },
    ] };
    if (turn.instruction === "clip") {
      check(turn.history.length && turn.edges.some(e => e.to === "two"), "missing history or edges");
      return { reply: "", actions: [{ op: "generate", id: `clip${turn.nodes.length}`, kind: "video", title: "Train", source: "sky", prompt: "Pan", seconds: 5 }] };
    }
    const edit = turn.instruction === "改成日落";
    if (edit) check(turn.selection[0] === "sky", "wrong selection");
    return { reply: "", actions: [{ op: "generate", id: edit ? "sunset" : "sky", title: "Sky", kind: "image", prompt: turn.instruction,
      ...(edit ? { source: turn.selection[0] } : {}) }] };
  };
  api.canvasQuote = async request => {
    if (request.prompt === "Limited") throw Object.assign(Error("Unsupported count"), { code: "CANVAS_VIDEO_IMAGE_COUNT",
      details: { images: 2, limits: { min_images: 1, max_images: 1 } } });
    if (request.prompt === "Sparring") {
      check(portraits.length === 2 && JSON.stringify(request.references) === JSON.stringify(portraits), "lost character references");
    } else check(request.reference === original && request.seconds === 5, "wrong clip source");
    return { token: "approved", price: 0.11, unit: "second", seconds: 5, resolution: "720p" };
  };
  api.canvasRender = async request => {
    check(request.token === "approved", "unapproved");
    submitted++;
    const path = `Canvas/video-1798534118365-${crypto.randomUUID()}.mp4`;
    projects.a[path] = "clip";
    return path;
  };
  api.canvasImage = async request => {
    images.push(request);
    if (images.length === 1) return render.promise;
    if (images.length === 2) throw Error("offline");
    const path = `Canvas/image-1798534118364-${crypto.randomUUID()}.png`;
    if (request.prompt === "Song" || request.prompt === "Yu") portraits.push(path);
    projects.a[path] = "variation";
    return path;
  };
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
  await click(nav);
  check(document.querySelectorAll(".canvas-project-list button").length === 2, "wrong project choices");
  await click(".canvas-cancel");
  check(!reads && !find(".drama-studio") && useAppStore.getState().sessions.length === 2, "cancel must not open or read a workspace");
  await click(nav);
  await click('.canvas-picker [type="submit"]');
  await until(() => find(".canvas-commands textarea") && find(".image-plane"), "no canvas");
  check(!find(".composer-toolbar"), "generic chat in canvas");
  await settings(defaults);
  check(find('.studio-effort [aria-checked="true"]')?.textContent === "high", "wrong initial effort");
  await click('.studio-effort [role="radio"]', "low");
  await click('.studio-models [type="submit"]');
  check(find(".canvas-commands form")?.innerText.includes("low"), "effort missing from composer");
  await input(".canvas-commands textarea", "创建一个画布 生成一个风景图");
  await click('.canvas-commands [type="submit"]');
  check(find('.image-world [data-status="running"]') && !capture.length && images[0]?.model === defaults.image && images[0]?.sessionId === "a", "not a canvas job");
  const original = `Canvas/image-1798534118363-${crypto.randomUUID()}.png`;
  projects.a[original] = "landscape";
  render.resolve(original);
  await until(() => find('.image-world img[src]'), "no preview on canvas");
  check(!find(".canvas-commands img"), "image in chat");
  await input(".canvas-commands textarea", "改成日落");
  await click('.canvas-commands [type="submit"]');
  check(images[1]?.reference === original && find('.image-world [data-status="failed"]'), "lost edit target or error");
  await click('.image-world [role="alert"] button');
  await until(() => document.querySelectorAll('.image-world img').length === 2, "retry failed");
  check(!capture.length && images.length === 3 && images[2].reference === original, "retry entered chat");
  async function command(value: string) {
    await input(".canvas-commands textarea", value);
    await click('.canvas-commands [type="submit"]');
  }
  await command("feedback");
  check(find(".canvas-log")?.innerText.includes("Try a sunset.") && images.length === 3, "discussion triggered media");
  await command("shots");
  check(document.querySelectorAll('.image-world [data-kind="shot"]').length === 2 && find(".canvas-edges line"), "missing shots or links");
  await command("clip");
  check(!submitted && find(".canvas-quote")?.innerText.includes("USD 0.55"), "missing price review");
  await click(".canvas-quote button:first-child");
  check(!submitted && find('[data-status="skipped"]'), "decline submitted clip");
  await command("clip");
  await click(".canvas-quote button:last-child");
  check(submitted === 1 && find(".image-world video") && !find(".canvas-commands video"), "wrong video destination");
  await command("生成一个帅哥和美女的古风人物三视图");
  await click(".canvas-commands form > button");
  await command("生成一段他俩打架的视频");
  useAppStore.setState({ selectingSessionId: "a" });
  await frame();
  await frame();
  check(stops === 0 && find(".image-plane"), "same-session refresh canceled the canvas request");
  pair.resolve({ reply: "", actions: [{ op: "generate", id: "duel", kind: "video", title: "Duel", prompt: "Sparring", sources: ["song", "yu"] }] });
  await until(() => find(".canvas-quote"), "missing two-character quote");
  useAppStore.setState({ selectingSessionId: undefined });
  const review = find(".canvas-quote")!.innerText;
  check(submitted === 1 && review.includes("松风公子") && review.includes("玉兰佳人"), "incomplete video review");
  await click(".canvas-quote button:last-child");
  check(submitted === 2 && document.querySelectorAll(".image-world video").length === 2, "expected one more clip");
  await command("wait");
  await click(".canvas-commands form footer button");
  check(stops === 1 && document.querySelectorAll(".image-world img").length === 4, "late reply applied after stop");
  await command("abort");
  await click(".canvas-commands form footer button");
  check(stops === 2 && find(".canvas-log > div:last-child > div")?.innerText === "已取消", "canceled request reported a failure");
  await command("limited");
  check(find('.image-world [data-status="failed"]')?.innerText.includes("参考图数量") && !find(".canvas-quote"), "missing model limit");
  const limitMessage = find('.canvas-log > div:last-child')?.innerText ?? "";
  check(limitMessage.includes("引用了 2 张图") && limitMessage.includes("参考图数量为 1 张") && limitMessage.includes("更换视频模型"), "missing failure conclusion in conversation");
  await command("invalid");
  check(find(".canvas-log > div:last-child > div")?.innerText.includes("未提交生成任务") && submitted === 2, "invalid plan misreported");
  // Test @ project file reference and Markdown reply rendering in CanvasCommands
  await click('.canvas-composer-tools [aria-label*="(@)"]');
  await until(() => find('.canvas-mention-menu [role="option"]'), "missing @ mention menu");
  await click('.canvas-mention-menu [role="option"]', "剧集/EP01/剧本.md");
  await until(() => find(".canvas-file-chip")?.innerText.includes("剧本.md"), "missing attached script chip");
  await command("按所附剧本拆镜");
  check(Array.isArray(lastAttachments) && lastAttachments.length === 1 && find(".canvas-log strong")?.innerText === "已读取剧本", "attachment or markdown missing");
  // Test direct shot creation, undo, and in-canvas lightbox without layout flip
  await click(".canvas-toolbar-actions button", "新建分镜");
  await until(() => find(".canvas-card-dialog"), "missing direct card editor");
  await input('.canvas-card-dialog textarea', "雨夜特写镜头");
  await click('.canvas-card-dialog [type="submit"]');
  check(document.querySelectorAll('.image-world [data-kind="shot"]').length === 3, "direct shot not created");
  await click('.canvas-toolbar-actions [aria-label="撤销"]');
  check(document.querySelectorAll('.image-world [data-kind="shot"]').length === 2, "undo did not revert direct shot");
  find('.image-world [data-kind="image"]')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await until(() => find(".canvas-lightbox"), "double-click did not open in-canvas lightbox");
  check(!!find(".image-plane"), "double-click ejected user from canvas");
  await click(".canvas-lightbox-actions button", "关闭");
  await click(".canvas-episodes");
  await until(() => find(".oh-drama-overview"), "no overview");
  await click(".studio-folder-button");
  await click(".canvas-cancel");
  check(find(".oh-drama-overview"), "folder cancel lost the active workspace");
  await settings(defaults, custom);
  check(!find('.studio-effort [role="radio"]') && find('.studio-effort')?.innerText.includes("不支持"), "off-only model offered reasoning");
  await click(".studio-models .studio-cancel");
  await settings(defaults);
  check(find('.studio-effort [aria-checked="true"]')?.textContent === "low", "cancel changed reasoning");
  await click(".studio-models .studio-cancel");
  check(find(".work-panel-tab-label")?.innerText.trim() === "无限画布", "wrong title");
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
  await click('.canvas-picker [type="submit"]');
  await until(() => document.querySelectorAll('.image-world img').length === 4, "canvas files lost on reopen");
  check(document.querySelectorAll('.image-world [data-kind="shot"]').length === 2 && document.querySelectorAll(".image-world video").length === 2
    && !find('.image-world [data-status="skipped"]') && submitted === 2, "lost board or replayed a job");
  await click(".canvas-episodes");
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
  await click('.canvas-picker [type="submit"]');
  await until(() => find(".image-start"), "missing empty board");
  check(!find(".image-world img"), "wrong project images");
  await click(".canvas-episodes");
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
