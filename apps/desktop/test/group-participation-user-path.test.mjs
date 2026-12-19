/** Isolated renderer with the real stores, composer draft, menus and inspector. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

const root = repositoryRoot();
const { build } = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");

const fixture = String.raw`
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { catalogs, flattenCatalog } from "@pi-desktop/i18n";
import { useAppStore } from "./stores/app-store";
import { hydrateGroupRunStates, useEmployeesStore } from "./stores/employees-store";
import { employeesApi } from "./lib/employees-api";
import { useComposerDraft } from "./features/chat/composer/hooks/useComposerDraft";
import { GroupChatHeader } from "./features/chat/group/GroupChatHeader";
import { GroupComposerBar } from "./features/chat/group/GroupComposerBar";
import { GroupInspectorDrawer } from "./features/chat/group/GroupInspectorDrawer";
import { GroupMessageIdentityHeader } from "./features/chat/group/GroupMessageChrome";
import "./styles/tokens.css";
import "./styles/ui-kit.css";
import "./styles/employees.css";
import "./styles/group-chat.css";

await i18n.use(initReactI18next).init({
  lng: "zh-CN", keySeparator: false, interpolation: { escapeValue: false },
  resources: { "zh-CN": { translation: flattenCatalog(catalogs["zh-CN"]) } },
});
const sent = [], configs = [], stopped = [], continued = [];
const sessionId = "test-group";
const employees = ["陈默", "林澈", "陆鸣"].map((displayName, i) => ({
  id: "m" + i, name: "m" + i, displayName, role: "Expert", description: "",
  avatarTone: "indigo", avatarGlyph: displayName[0], knowledgeSources: [],
}));
const session = { id: sessionId, title: "Team", sessionKind: "group", mode: "agent",
  groupConfig: { mode: "discuss", memberIds: ["m0", "m1", "m2"], mutedIds: ["m1"] } };
window.piDesktop = { invoke: async (channel, payload) => {
  if (channel !== "pi-desktop/group/send") throw new Error("Unexpected call: " + channel);
  sent.push(payload);
  return { ok: true, data: { ok: true } };
} };
employeesApi.updateSessionGroupConfig = async (id, config) => { configs.push({ id, config }); return { ok: true }; };
employeesApi.stopGroupRun = async id => { stopped.push(id); return true; };
employeesApi.continueGroupRun = async id => { continued.push(id); return { ok: true, runId: "r" }; };
useEmployeesStore.setState({ loaded: true, employees });
useAppStore.setState({ activeSessionId: sessionId, sessions: [session], refreshSessions: async () => {},
  workspace: { path: "/repo", name: "repo" },
  composerPrefill: { sessionId, text: "保留草稿", fileReferences: [{ path: "/repo/notes.md", name: "notes.md", kind: "file" }] },
});
const noop = () => {};
let draft;
function Fixture() {
  const sessions = useAppStore(s => s.sessions);
  const current = sessions[0];
  draft = useComposerDraft({
    variant: "docked", activeSessionId: sessionId, workspacePath: "/repo", sessions,
    composerPrefill: useAppStore(s => s.composerPrefill), clearComposerPrefill: useAppStore(s => s.clearComposerPrefill),
    t: i18n.t, invalidateComposerTransforms: noop, inputBlocked: false,
  });
  return <>
    <GroupChatHeader session={current} inspectorOpen onToggleInspector={noop} />
    <GroupComposerBar session={current} />
    <div ref={draft.ref} contentEditable />
    <GroupMessageIdentityHeader message={{senderSnapshot: { ...employees[2], employeeId: "m2", modelId: "test/minimax-m4" },
      routeMeta: { kind: "broadcast", round: 1, maxRounds: 4, reason: "擅长交付风险" } }} />
    <GroupMessageIdentityHeader message={{senderSnapshot: { ...employees[0], employeeId: "m0" },
      routeMeta: { kind: "handoff", round: 9, continuousHandoff: true } }} />
    <GroupInspectorDrawer session={current} onClose={noop} />
  </>;
}
const find = selector => document.querySelector(selector);
const all = selector => Array.from(document.querySelectorAll(selector));
const status = () => find('.group-composer-routing [role="status"]')?.textContent ?? "";
const stats = () => find('.group-inspector-drawer [data-testid="group-run-stats"]')?.textContent ?? "";
const handoffRounds = () => find('[data-testid="group-continuous-handoff"]');
const menu = () => all(".group-member-actions.is-open button");
const avatar = id => find('[data-testid="group-actions-' + id + '"]');
const nextPaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
function check(ok, message) {
  if (!ok) throw new Error(message + " | " + document.body.innerText.slice(0, 850));
}
async function click(button) {
  check(button, "missing button");
  button.click();
  await nextPaint();
}
async function select(index, value) {
  const control = all(".group-participation-settings select")[index];
  control.value = value;
  control.dispatchEvent(new Event("change", { bubbles: true }));
  await nextPaint();
  check(control.value === value, "failed to persist " + value);
}
function state(patch) {
  useEmployeesStore.getState().setGroupRunState({ sessionId, running: false,
    round: 1, maxRounds: 4, activeSpeakerIds: [], queuedSpeakerIds: [], ...patch });
}
function checkDraft(expected) {
  check(draft.readLiveDraft() === expected, "unexpected draft: " + JSON.stringify(draft.readLiveDraft()));
  check(draft.activeFileReferences.length === 1 && draft.activeFileReferences[0].name === "notes.md", "attachment lost");
}
window.groupProbe = async () => {
  const app = createRoot(find("#root"));
  flushSync(() => app.render(<Fixture />));
  await nextPaint();
  checkDraft("保留草稿");
  check(all('[role="radio"]').length === 4, "collaboration modes missing");
  check(!find('[data-testid="group-route-pill"]') && all(".group-msg-header").every(el => !el.textContent.includes("轮")), "historical round badges still visible");
  check(find(".group-msg-name").title.includes("擅长交付风险"), "moderator reason missing from name");
  check(find(".group-msg-header").textContent.includes("minimax-m4") && find(".group-msg-followup"), "model or follow-up lost");
  check(!status() && !stats() && !handoffRounds(), "idle discussion should not show counters or relay settings");
  await click(all('[role="radio"]')[1]);
  check(handoffRounds().value === "continuous" && configs.at(-1).config.continuousHandoff === true, "first handoff should be unlimited");
  await select(0, "standard");
  await click(all('[role="radio"]')[0]);
  await click(all('[role="radio"]')[1]);
  check(handoffRounds().value === "standard" && configs.at(-1).config.maxTurns === 12, "a saved default-sized limit was forgotten");
  await click(all('[role="radio"]')[0]);
  await click(avatar("m1"));
  check(menu().length === 3 && menu()[1].disabled && menu()[2].disabled, "muted actions must be disabled");
  await click(avatar("m1"));
  await click(all(".group-member-pill-main")[0]);
  await click(all(".group-member-pill-main")[0]);
  checkDraft("保留草稿 @陈默 ");
  await click(avatar("m2"));
  check(getComputedStyle(find(".group-member-actions")).visibility === "visible", "hidden popover");
  await click(menu()[0]);
  await click(find(".group-mention-all"));
  const expected = "保留草稿 @陈默 @陆鸣 @所有人 ";
  checkDraft(expected);
  check(sent.length === 0, "draft actions must not send");
  await click(avatar("m2"));
  await click(menu().find(b => b.textContent === "邀请发言"));
  check(sent.length === 1 && sent[0].sessionId === sessionId && sent[0].text === "@陆鸣 请结合刚才的讨论，补充你的看法。", "invite target or content");
  checkDraft(expected);
  await click(avatar("m0"));
  check(menu()[1].disabled, "pending send must disable a second invitation");
  await click(avatar("m0"));
  useAppStore.setState({ runningSessions: {} });
  state({ running: true, activeSpeakerIds: ["m0"], queuedSpeakerIds: ["m2"],
    routeKind: "broadcast", turnsStarted: 1, maxTurns: 3 });
  await nextPaint();
  check(!status() && stats().includes("第 1/4 轮") && stats().includes("已发起 1/3 次发言"), "bounded counters not confined to inspector");
  check(all(".group-member-status").map(s => s.textContent).join() === "正在回复,已静音,等待发言", "in-flight status");
  await click(avatar("m0"));
  check(menu()[1].disabled && menu()[2].disabled, "running actions must be disabled");
  await click(avatar("m0"));
  await click(find(".group-composer-routing button"));
  check(stopped.length === 1 && stopped[0] === sessionId, "wrong stop target");
  state({ completedSpeakerIds: ["m0"], failedSpeakerIds: ["m2"], notice: "turnLimit" });
  await nextPaint();
  check(status().includes("发言次数上限"), "limit notice");
  check(all(".group-member-status").map(s => s.textContent).join() === "已回复,已静音,回复失败", "settled status");
  useEmployeesStore.setState({ employees: employees.map(e => e.id === "m0" ? { ...e, displayName: "陆鸣" } : e) });
  await nextPaint();
  await click(avatar("m2"));
  await click(menu().find(b => b.textContent === "请对方总结讨论"));
  check(sent.length === 2 && sent[1].text.startsWith("@m2 请总结"), "ambiguous summary target");
  checkDraft(expected);
  useAppStore.setState({ runningSessions: {} });
  await select(0, "everyone");
  await select(0, "mentions");
  await select(1, "1");
  await select(2, "5");
  await select(3, "100000");
  const settings = configs.at(-1);
  check(settings.id === sessionId && settings.config.replyPolicy === "mentions" && settings.config.maxRounds === 1 &&
    settings.config.maxTurns === 5 && settings.config.maxRunTokens === 100000 && settings.config.mutedIds[0] === "m1",
    "limits or mute not saved together");
  state({ notice: "tokenLimit", tokensUsed: 120000, maxRunTokens: 100000 });
  await nextPaint();
  check(status().includes("Token 预算") && status().includes("12万/10万"), "token budget notice or progress");
  await select(3, "0");
  check(!("maxRunTokens" in configs.at(-1).config) || configs.at(-1).config.maxRunTokens === undefined, "no-limit option kept a ceiling");
  state({ notice: "mentionRequired" });
  await nextPaint();
  check(status().includes("@所有人") && find('[data-status="idle"]'), "missing no-reply explanation");
  await click(all('[role="radio"]')[1]);
  const limits = all(".group-participation-settings select");
  check(limits.length === 3 && handoffRounds() === limits[0] && limits[0].value === "standard" &&
    limits[1].value === "5" && limits[2].value === "0", "handoff must default to the existing limits");
  useEmployeesStore.setState({ groupRunStates: {} });
  await nextPaint();
  check(!status() && !stats(), "idle group has fabricated run counters");
  // Change the schedule on a paused request without overwriting the standard limits.
  check(find(".group-participation-settings").textContent.includes("最多 4 轮") && !find(".group-composer-routing"),
    "standard schedule should reflect the two unmuted members only in group info");
  state({ notice: "turnLimit", resumable: true, round: 4, maxRounds: 4, turnsStarted: 4, maxTurns: 5 });
  await nextPaint();
  check(!handoffRounds().disabled, "cannot change paused handoff");
  await select(0, "continuous");
  const continuous = configs.at(-1).config;
  check(continuous.continuousHandoff === true && continuous.maxRounds === 1 && continuous.maxTurns === 5 &&
    !find('[data-testid="group-continue"]').disabled, "opting in lost the saved limits or paused request");
  const participation = find(".group-participation-settings");
  check(stats().includes("最近一次执行") && stats().includes("第 4/4 轮") && stats().includes("已发起 4/5 次发言"),
    "changing preferences rewrote the paused run");
  check(!participation.textContent.includes("最大发言次数") && participation.textContent.includes("费用") &&
    all(".group-participation-settings select")[1] === find('[data-testid="group-token-budget"]'), "continuous mode limits or cost hint");
  await select(1, "100000");
  check(configs.at(-1).config.continuousHandoff && configs.at(-1).config.maxRunTokens === 100000, "continuous token budget");
  useEmployeesStore.setState({ groupRunStates: {} });
  await nextPaint();
  check(!status() && !find(".group-composer-routing"), "idle handoff still repeats its setting");
  state({ running: true, continuousHandoff: true, round: 9, maxRounds: 0, turnsStarted: 13,
    routeKind: "handoff", tokensUsed: 10000, maxRunTokens: 100000 });
  await nextPaint();
  check(handoffRounds().disabled && find(".group-status-pill").textContent === "群内讨论中…" && !status(), "live counters in chat");
  check(stats().includes("第 9 轮") && stats().includes("已发起 13 次发言") && stats().includes("已用 1万/10万 Token") &&
    !stats().includes("/0"), "continuous stats or budget missing in inspector");
  state({ running: true, continuousHandoff: true, round: 9, maxRounds: 0, turnsStarted: 13,
    retrying: { employeeId: "m2", attempt: 1, maxAttempts: 3 } });
  await nextPaint();
  check(status().includes("正在重试 陆鸣") && !status().includes("次发言"), "retry disappeared");
  state({ notice: "awaitingUser", awaitingSpeakerIds: ["m2"], turnsStarted: 1 });
  await nextPaint();
  check(status().includes("陆鸣 在等你回复") && !find('[data-testid="group-continue"]'), "waiting question hidden");
  state({ continuousHandoff: true, maxRounds: 0, notice: "handoffStalled", skippedSpeakerIds: ["m1"], resumable: true });
  await nextPaint();
  check(status().includes("暂无进展") && status().includes("点击「继续」") && !handoffRounds().disabled, "missing stall explanation");
  await click(find('[data-testid="group-continue"]'));
  check(continued.length === 1 && continued[0] === sessionId && handoffRounds().disabled, "pending continuation not protected");
  useAppStore.setState({ runningSessions: {}, isRunning: false });
  useEmployeesStore.setState({ groupRunStates: {} });
  await nextPaint();
  await select(0, "standard");
  check(configs.at(-1).config.continuousHandoff === false && all(".group-participation-settings select")[1].value === "5" &&
    find('[data-testid="group-token-budget"]').value === "100000" && !status(), "standard limits not restored");
  await click(all('[role="radio"]')[0]);
  check(!handoffRounds() && all(".group-participation-settings select")[0].value === "mentions", "policy lost after mode change");
  await click(all('[role="radio"]')[1]);
  check(handoffRounds().value === "standard" && configs.at(-1).config.continuousHandoff === false, "explicit standard preference lost");
  await click(all('[role="radio"]')[0]);
  checkDraft(expected);
  // A reloaded renderer adopts the main process snapshot, but never over a live state.
  useEmployeesStore.setState({ groupRunStates: {} });
  useAppStore.setState({ runningSessions: {} });
  employeesApi.groupRunStates = async () => ({ states: [{ sessionId, running: true, round: 1, maxRounds: 4,
    activeSpeakerIds: ["m2"], queuedSpeakerIds: [], routeKind: "router", turnsStarted: 2, maxTurns: 5 }] });
  await hydrateGroupRunStates();
  await nextPaint();
  check(useAppStore.getState().runningSessions[sessionId] && !status() && stats().includes("2/5") &&
    find(".group-composer-routing .emp-btn--danger"), "reload lost the running group");
  state({ notice: "stopped", resumable: true });
  await hydrateGroupRunStates();
  await nextPaint();
  check(!status().includes("2/5") && status().includes("已停止讨论"), "a stale snapshot replaced a live state");
  state({ notice: "reviewPending", resumable: true });
  await nextPaint();
  check(status().includes("让系统重新审核") && !status().includes("等你回复") && find('[data-testid="group-continue"]'), "missing review-only retry");
  useAppStore.setState({ runningSessions: {} });
  await nextPaint();
  await click(find('[data-testid="group-continue"]'));
  check(continued.length === 2 && continued[1] === sessionId && useAppStore.getState().runningSessions[sessionId],
    "continue target or running state");
  state({ notice: "allSpoken" });
  await nextPaint();
  check(!find('[data-testid="group-continue"]'), "continue offered for a finished run");
  // The coordinator's task board renders the main process's statuses, dependencies and missing outputs.
  check(!find('[data-testid="group-task-board"]'), "task board shown without a plan");
  state({ running: true, tasks: [
    { id: "api", title: "实现接口", assigneeId: "m0", dependsOn: [], outputs: ["src/api.ts"], status: "done" },
    { id: "ui", title: "页面", assigneeId: "m2", dependsOn: ["api"], outputs: ["src/ui.tsx"], status: "failed",
      note: "missingOutput", missingOutputs: ["src/ui.tsx"] },
    { id: "qa", title: "验收", assigneeId: "m0", dependsOn: ["ui"], outputs: [], status: "blocked", note: "upstream" },
  ] });
  await nextPaint();
  const board = find('[data-testid="group-task-board"]');
  check(board?.open && board.textContent.includes("已完成 1/3") &&
    all(".group-task").map(r => r.dataset.status).join() === "done,failed,blocked", "task board progress or order");
  const page = find('[data-task-id="ui"]').textContent;
  check(page.includes("依赖：实现接口") && page.includes("缺失：src/ui.tsx") && page.includes("声明的产出缺失"),
    "task dependency or missing output");
  check(find('[data-task-id="qa"]').textContent.includes("上游任务未完成"), "blocked reason");
  state({ notice: "allSpoken" });
  useAppStore.setState({ runningSessions: {} });
  await nextPaint();
  // Order decides handoff stages and crew order: the ends cannot move, and each move starts from the saved order.
  const order = () => all('[data-testid^="group-move-up-"]').map(b => b.dataset.testid.slice("group-move-up-".length)).join();
  check(find('[data-testid="group-move-up-m0"]').disabled && find('[data-testid="group-move-down-m2"]').disabled, "ends must not move");
  await click(find('[data-testid="group-move-down-m0"]'));
  check(configs.at(-1).config.memberIds.join() === "m1,m0,m2" && configs.at(-1).config.leaderId === "m0" &&
    configs.at(-1).config.mutedIds[0] === "m1", "move lost the order, the leader or the mute");
  await click(find('[data-testid="group-move-up-m2"]'));
  check(configs.at(-1).config.memberIds.join() === "m1,m2,m0" && order() === "m1,m2,m0", "second move used a stale order");
  flushSync(() => app.unmount());

  // Use the actual store and desktop API; capture only the IPC boundary.
  const image = { kind: "image", name: "image.png", path: "/repo/image.png", mimeType: "image/png", localReference: "selected" };
  const text = "@/repo/image.png @林澈 看下这个页面有哪些问题";
  const ref = "attachments/" + "a".repeat(64);
  const saved = { kind: "image", name: image.name, ref, inlinePath: "@/repo/image.png", mimeType: image.mimeType };
  const messages = [{ id: "user", role: "user", content: text, attachments: [saved] },
    { id: "reply", role: "assistant", content: "reply" }];
  const reset = () => useAppStore.setState({ isRunning: false, runningSessions: {}, messages });
  reset();
  await useAppStore.getState().sendPrompt(text, { text, fileReferences: [{ ...image, token: "\ue001" }] }, sessionId);
  check(sent.at(-1).attachments?.[0]?.localReference === image.localReference &&
    sent.at(-1).attachments[0].path === image.path, "send lost the selected image");
  const actions = [s => s.retryAssistantMessage("reply"), s => s.retryLastPrompt(),
    s => s.editUserMessage("user", text + " again", [saved])];
  for (const action of actions) {
    reset();
    const before = sent.length;
    await action(useAppStore.getState());
    const payload = sent.at(-1);
    check(sent.length === before + 1 && payload.truncateFromMessageId === "user" &&
      payload.attachments?.[0]?.path === ref && payload.attachments[0].inlinePath === saved.inlinePath,
      "retry/edit must replay the saved image, not the original path");
  }
  reset();
  await useAppStore.getState().editUserMessage("user", "@林澈 text only", []);
  check(sent.at(-1).text === "@林澈 text only" && !sent.at(-1).attachments?.length, "removed image reappeared");
  reset();
  window.piDesktop.invoke = async () => { throw new Error("image is unavailable"); };
  await useAppStore.getState().retryLastPrompt();
  const restored = useAppStore.getState();
  check(!restored.isRunning && restored.messages[0]?.attachments?.[0]?.ref === ref &&
    restored.messages[1]?.id === "reply", "a failed image retry lost the original transcript");
  return "passed";
};
`;

test("group chat keeps controls and notices, moves counters to group info and remembers handoff limits", {
  skip: process.platform === "linux" && !process.env.DISPLAY ? "Electron requires a display" : false,
}, async () => {
  const temp = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "group-participation-"));
  try {
    await build({
      stdin: { contents: fixture, resolveDir: join(root, "apps/desktop/src"), loader: "tsx" },
      outfile: join(temp, "renderer.js"), bundle: true, platform: "browser", format: "esm", jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
      alias: {
        "@pi-desktop/i18n": join(root, "packages/i18n/src"),
        "@pi-desktop/shared": join(root, "packages/shared/src"),
      },
      nodePaths: [join(root, "apps/desktop/node_modules")],
    });
    await writeFile(join(temp, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><div id="root"></div><script type="module" src="renderer.js"></script>');
    await writeFile(join(temp, "main.cjs"), `
const { app, BrowserWindow } = require("electron");
const path = require("node:path");
app.setPath("userData", path.join(__dirname, "profile"));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1100, height: 800,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false, offscreen: process.platform === "win32" } });
  win.webContents.on("console-message", (event) => console.error(event.message));
  try {
    await win.loadFile(path.join(__dirname, "index.html"));
    const result = await win.webContents.executeJavaScript("window.groupProbe()");
    console.log("GROUP_PROBE " + result);
    app.exit(0);
  } catch (error) { console.error(error.stack || error); app.exit(1); }
});`);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout } = await promisify(execFile)(resolveElectronBinary(root).electronBinary, [join(temp, "main.cjs")], {
      env, timeout: 60_000, killSignal: "SIGKILL",
    });
    assert.match(stdout, /GROUP_PROBE passed/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
