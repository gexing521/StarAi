import { createRoot } from "react-dom/client";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { catalogs, flattenCatalog } from "@pi-desktop/i18n";
import { SidebarPrimaryNav } from "../../src/components/SidebarNavigation";
import { WorkPanel } from "../../src/components/workpanel/WorkPanel";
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
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
  await frame();
}
function Shell() {
  const open = useAppStore(s => s.workPanelOpen);
  return <><SidebarPrimaryNav onNewTask={() => {}} /><main style={{ flex: 1 }} />{open && <WorkPanel containerWidth={1280} sidebarWidth={250} />}</>;
}

const dir = "剧集/EP01";
const nav = '[data-nav="drama"]';
const cards = ".oh-story-shot-card";
const submit = '.drama-review [type="submit"]';
const capture: { sessionId: string; content: string }[] = [];
const projects: Record<string, Record<string, string>> = {
  a: {
    [`${dir}/剧本.md`]: "# EP01 · The last train\n## EP01-SC01 · Window\nRain",
    [`${dir}/分镜.md`]: "## SHOT-001 · Window\n- 来源：EP01-SC01\n- 时长：4秒\n- 关联资产：IMG-A\n### 首帧提示词\n> Rain\n## SHOT-002 · Train\n- 时长：3秒",
    [`${dir}/图片提示词.md`]: "## IMG-A · Mira\n- 核心提示词：A passenger",
    [`${dir}/视频提示词.md`]: "## MOTION-A · Arrival\n- 分镜：SHOT-001\n- 核心提示词：Push in",
    [`${dir}/制作成果/IMG-A-01.png`]: "design",
    [`${dir}/制作成果/SHOT-002-01.png`]: "train",
    "剧集/EP02/分镜.md": "## SHOT-001 · Lake\n- 时长：6秒",
  },
  b: {},
};
const sessions = ["a", "b"].map(id => ({ id, title: id, projectPath: `/${id}`, messageCount: 3, mode: "agent" }));
function switchTo(sessionId: string) {
  useAppStore.setState(s => ({ ...switchWorkPanelSession(s, sessionId), activeSessionId: sessionId,
    activeProjectPath: `/${sessionId}`, workspace: { path: `/${sessionId}`, name: sessionId }, messages: [], isRunning: false }));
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
  Object.assign(window, { piDesktop: { invoke: async () => ({ ok: true, data: {} }), on: () => () => {} } });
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
  api.prompt = async request => { capture.push(request); };
  useAppStore.setState({ sessions, page: "chat", workPanelWidth: 490, retainedSessionIds: ["a", "b"] });
  switchTo("a");
  const root = createRoot(find("#root")!, { onUncaughtError: (error, info) => { document.body.innerText = String(error) + info.componentStack; } });
  root.render(<Shell />);
  await until(() => find(nav), "no sidebar entry");
  await click(nav);
  await until(() => find(".oh-drama-overview"), "no overview");
  check(find(".drama-studio")!.clientWidth > 280 && find(".drama-studio")!.clientHeight > 300, "panel size");
  await click("#drama-shots");
  check(document.querySelectorAll(cards).length === 2, "shot count");
  await click(`${cards} .oh-story-card-actions button`, "修改镜头");
  await input(".drama-review textarea", "Use a six-second close-up");
  await click(submit);
  check(capture.length === 1 && capture[0].sessionId === "a" && capture[0].content.includes("SHOT-001")
    && capture[0].content.includes("six-second") && !capture[0].content.includes("SHOT-002"), "revision target");
  projects.a[`${dir}/分镜.md`] = projects.a[`${dir}/分镜.md`].replace("4秒", "6秒");
  finish();
  await until(() => find(`${cards} header`)?.innerText.includes("6"), "revision not reflected");
  await click(`${cards} .oh-story-card-actions button`, "生成关键帧");
  check(capture.length === 1 && find(".drama-review")?.innerText.includes("IMG-A-01.png"), "approval or reference missing");
  await click('.drama-review [type="button"]');
  check(capture.length === 1 && !find("dialog"), "cancel sent a prompt");
  await click(`${cards} .oh-story-card-actions button`, "生成关键帧");
  await click(submit);
  const request = capture[1];
  check(capture.length === 2 && request.sessionId === "a" && request.content.includes("GenerateImages"), "wrong generation owner");
  const stem = /"outputStem": "([^"]+)"/.exec(request.content)?.[1];
  check(stem?.startsWith(`${dir}/制作成果/SHOT-001-`), "wrong output stem");
  await until(() => find('.oh-story-task-board [data-status="running"]'), "job was not tracked");
  projects.a[`${stem}.png`] = "result";
  finish();
  await until(() => find('.oh-story-task-board [data-status="succeeded"]'), "render not reconciled");
  await click("#drama-shots");
  await until(() => find(`${cards} img[src^="data:image"]`), "no scoped preview");
  await click("#drama-assets");
  check(find(".oh-story-asset-card")?.innerText.includes("Mira"), "design missing");
  await click("#drama-canvas");
  check(find(".oh-story-canvas-viewport")!.clientHeight > 180 && document.querySelectorAll(".oh-story-canvas-node").length >= 3, "canvas missing");
  await click("#drama-sequence");
  await click(".oh-story-sequence-summary button");
  check(find(".drama-review")?.innerText.includes(`${stem}.png`), "cut omitted selected source");
  await click('.drama-review [type="button"]');
  const select = find(".drama-toolbar select") as HTMLSelectElement;
  select.value = "剧集/EP02";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await until(() => find(".oh-drama-overview") && find(".drama-studio")?.innerText.includes("Lake"), "episode not switched");
  check(!find(".drama-studio")?.innerText.includes("Mira"), "cross-episode asset");
  let release!: () => void;
  hold = new Promise(resolve => { release = resolve; });
  await click(".drama-toolbar button");
  switchTo("b");
  await frame();
  await click(nav);
  release();
  hold = undefined;
  await until(() => find(".drama-start"), "empty project not shown");
  check(!document.body.innerText.includes("Lake"), "stale project result");
  await input(".drama-start textarea", "A new story");
  await click('.drama-start [type="submit"]');
  check(capture[2]?.sessionId === "b" && capture[2].content.includes("A new story"), "creation session");
  switchTo("a");
  await until(() => find(".oh-drama-overview"), "session view not restored");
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
