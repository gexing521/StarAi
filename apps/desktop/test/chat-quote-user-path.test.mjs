/** Real transcript, menu, draft, history, send and queue; only the desktop bridge is simulated. */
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
import { api } from "./lib/api";
import { employeesApi } from "./lib/employees-api";
import { requestChatQuote } from "./lib/chat-quote";
import { buildTranscriptEntries } from "./lib/assistant-turns";
import { optimisticUserMessage } from "./lib/session-transcript";
import { promptAttachmentsFromMessage } from "./stores/helpers/store-helpers";
import { SlotSessionProvider } from "./plugins/renderer-slots/use-slots";
import { TranscriptMenuProvider } from "./features/chat/transcript/TranscriptMenu";
import { MessageRow } from "./features/chat/transcript/MessageRow";
import { AssistantTurn } from "./features/chat/transcript/AssistantTurn";
import { GeneratedImages } from "./features/chat/transcript/GeneratedImages";
import { ChatQuotes } from "./features/chat/composer/ChatQuotes";
import { useComposerDraft } from "./features/chat/composer/hooks/useComposerDraft";
import { useComposerInputHistory } from "./features/chat/composer/hooks/useComposerInputHistory";
import { useComposerSubmit } from "./features/chat/composer/hooks/useComposerSubmit";
import "./styles/tokens.css";
import "./styles/ui-kit.css";
import "./styles/composer.css";

await i18n.use(initReactI18next).init({ lng: "zh-CN", keySeparator: false, interpolation: { escapeValue: false },
  resources: { "zh-CN": { translation: flattenCatalog(catalogs["zh-CN"]) } } });
const now = new Date().toISOString();
const ref = "attachments/" + "a".repeat(64);
const user = { id: "u", role: "user", content: "保留这一句，然后改写后半句。", createdAt: now,
  attachments: [{ kind: "image", ref, mimeType: "image/png", name: "原图.png" }] };
const answer = { id: "a", role: "assistant", status: "complete", content: "先核对 **这一段**，再继续。", thinking: "PRIVATE_TEST_MARKER", createdAt: now };
const generated = { id: "g", role: "tool", content: "", toolName: "GenerateImages", createdAt: now,
  toolResult: { kind: "generated-images", results: ["out", "second"].map(name => ({ status: "succeeded", path: "/repo/" + name + ".png", mimeType: "image/png" })) } };
const entry = buildTranscriptEntries([answer]).entries[0];
const sessions = [{ id: "s", sessionKind: "group", mode: "agent" }, { id: "other", mode: "agent" }, { id: "remote:locked", source: "remote" }];
const sent = [], reads = [], notices = [];
let reject = true;
const noop = () => {};
const dataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZypcAAAAASUVORK5CYII=";
const imageEntry = buildTranscriptEntries([{ ...answer, id: "images",
  content: "![local](/repo/body.png)\n\n![missing](/repo/missing.png)\n\n![web](https://images.invalid/test.png)\n\n![inline](" + dataUrl + ")" }]).entries[0];
let delayPreview = false, releasePreview;
api.fsReadImageDataUrl = async (path, mime, id) => {
  reads.push({ path, id });
  if (path.endsWith("missing.png")) throw new Error("unavailable");
  if (delayPreview && id === "s" && path.endsWith("body.png")) await new Promise(done => { releasePreview = done; });
  return { kind: "image", dataUrl };
};
api.removeQueuedPrompt = async () => {};
employeesApi.sendGroupMessage = async payload => { sent.push(payload); if (reject) throw new Error("mock rejected"); return { ok: true }; };
useAppStore.setState({ activeSessionId: "s", sessions, page: "chat", workspace: { path: "/repo" }, pluginViews: [],
  showToast: msg => notices.push(msg), refreshSessions: async () => {}, composerPrefill: { sessionId: "s", text: "已有问题",
    fileReferences: [{ kind: "file", path: "notes.md", name: "notes.md" }] } });
let draft, submit, history;
function Fixture() {
  const id = useAppStore(s => s.activeSessionId);
  draft = useComposerDraft({ variant: "docked", activeSessionId: id, sessions, workspacePath: "/repo",
    composerPrefill: useAppStore(s => s.composerPrefill), clearComposerPrefill: useAppStore(s => s.clearComposerPrefill),
    t: i18n.t, invalidateComposerTransforms: noop, inputBlocked: false });
  history = useComposerInputHistory({ draftKey: id, referenceSessionId: id, draft });
  submit = useComposerSubmit({ value: draft.value, draftKey: id, activeSessionId: id, modelReady: true, sendBlocked: false,
    invalidateComposerTransforms: noop, pasting: false, activeFileReferences: draft.activeFileReferences, t: i18n.t,
    sendPrompt: useAppStore.getState().sendPrompt, queuedPrompts: [], showToast: useAppStore.getState().showToast,
    recordHistory: history.record, draft }).submit;
  return <SlotSessionProvider sessionId={id}><TranscriptMenuProvider sessionId={id}>
    <MessageRow message={user} isRunning={false} />
    <AssistantTurn entry={entry} isActive={false} />
    <AssistantTurn entry={imageEntry} isActive={false} />
    <GeneratedImages message={generated} />
    <div className="composer-shell" style={{width: 360}}>
      <ChatQuotes draft={draft} blocked={false} onEdit={noop} />
      <div id="editor" ref={draft.ref} contentEditable />
    </div>
  </TranscriptMenuProvider></SlotSessionProvider>;
}
const q = sel => document.querySelector(sel);
const all = sel => Array.from(document.querySelectorAll(sel));
const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const check = (ok, reason) => { if (!ok) throw Error(reason + " / " + document.body.innerText.slice(0, 300)); };
const menu = label => all("[data-context-menu-root-item]").find(b => b.textContent.trim() === label);
async function open(node) {
  check(node, "Missing menu target");
  node.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 55, clientY: 90, button: 2 }));
  await paint();
}
async function action(label) {
  const item = menu(label);
  check(item, "Missing menu item " + label);
  getSelection().removeAllRanges();
  item.click();
  await paint();
}
async function switchTo(id) { useAppStore.setState({ activeSessionId: id }); await paint(); }
const count = () => all(".composer-quote").length;
const excerpts = () => draft.activeFileReferences.filter(r => r.kind === "quote").map(r => r.text);
async function probeImages() {
  const initial = count();
  const last = () => draft.activeFileReferences.at(-1);
  const removeLast = async () => { all(".composer-quote-remove").at(-1).click(); await paint(); };
  for (const node of [q('img[alt="web"]'), q('img[alt="inline"]'), q(".chat-image-chip")]) {
    await open(node);
    check(!menu("引用图片"), "unavailable, inline or network image became a local attachment");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await paint();
  }
  check(!reads.some(({ path }) => /^(https?|data):/i.test(path)), "untrusted URI read locally");
  all(".generated-image-thumb")[1].focus();
  await open(all(".generated-image-thumb img")[1]);
  await action("引用图片");
  check(last().quoted && last().path === "/repo/second.png", "wrong thumbnail source");
  check(document.activeElement === draft.ref.current, "thumbnail menu stole focus from the editor");
  await removeLast();
  q(".generated-image-preview").click(); await paint();
  const quote = q("dialog[open] .generated-image-viewer-header-actions .chat-quote-mark")?.closest("button");
  check(quote && q("dialog[open] a[download]"), "missing viewer quote or download");
  quote.click(); await paint(); await paint();
  check(!q("dialog[open]") && last().quoted && last().path === "/repo/out.png" && document.activeElement === draft.ref.current, "viewer focus or original");
  await removeLast();
  await open(q('img[alt="local"]'));
  check(menu("复制完整地址"), "Markdown file menu lost");
  delayPreview = true;
  await action("引用图片");
  check(last().quoted && last().path === "/repo/body.png" && releasePreview && !q(".composer-quote-image img"), "expected pending Markdown preview");
  await switchTo("other");
  delayPreview = false;
  releasePreview(); await paint();
  check(!count() && !draft.activeFileReferences.length && !draft.imagePreview.sources?.size && !sent.length, "late preview changed the next session");
  await switchTo("s");
  check(count() === initial + 1 && last().path === "/repo/body.png" && q(".composer-quote-image img"), "missing restored Markdown image");
  await removeLast();
  check(count() === initial, "removed another reference");
}
window.quoteProbe = async () => {
  const app = createRoot(q("#root"));
  flushSync(() => app.render(<Fixture />));
  await paint();
  const original = q(".message-user-text");
  const selected = q(".assistant-turn-fragment strong");
  check(draft.readLiveDraft() === "已有问题", "initial draft");
  await open(original);
  await action("引用消息");
  check(excerpts()[0] === user.content && document.activeElement === draft.ref.current, "whole user message and focus");
  check(selected, "missing rendered Markdown");
  getSelection().selectAllChildren(selected);
  await open(selected);
  await action("引用选中文本");
  check(excerpts()[1] === "这一段", "selection was lost to menu focus");
  await open(selected);
  await action("引用消息");
  check(excerpts()[2] === answer.content && !q(".composer-quotes").textContent.includes(answer.thinking), "answer copied non-body text");
  const range = document.createRange();
  range.setStart(original, 0); range.setEnd(selected, 1);
  getSelection().removeAllRanges(); getSelection().addRange(range);
  await open(selected);
  check(!menu("引用选中文本"), "cross-row selection leaked");
  await action("选中消息文本");
  await open(selected);
  await action("引用选中文本");
  check(excerpts().at(-1).includes("先核对") && !excerpts().at(-1).includes(user.content), "select whole answer");
  q(".composer-quote-remove").click(); await paint();
  check(count() === 3 && excerpts()[0] === "这一段", "remove one quote");
  await probeImages();
  await open(q(".message-attachment-image-chip button"));
  check(menu("复制完整地址"), "file actions disappeared");
  await action("引用图片");
  await open(q(".generated-image-preview img"));
  await action("引用图片");
  check(all(".composer-quote-image img").length === 2, "image previews");
  check(draft.readLiveDraft() === "已有问题" && draft.activeFileReferences[0].path === "notes.md" && !sent.length, "quote replaced or sent draft");
  const injected = "/compact @陈默 @all /skill:old pi-desktop://session/ignored @/tmp/example.png";
  requestChatQuote("s", { kind: "text", text: injected }); await paint();
  const box = q(".composer-quotes");
  check(box.scrollWidth <= box.clientWidth + 1, "long quotes overflow");
  all(".composer-quote summary").at(-1).click(); await paint();
  check(q(".composer-quote details[open] div").textContent === injected && !box.querySelector("a"), "expand literal text");
  requestChatQuote("s", { kind: "text", text: "x".repeat(65537) }); await paint();
  check(count() === 6 && notices.length > 0, "oversized quote");
  await switchTo("other");
  requestChatQuote("s", { kind: "image", path: "late.png", name: "late.png" }); await paint();
  check(!count() && !draft.readLiveDraft() && !reads.some(item => item.path === "late.png"), "session switch leaked references");
  await switchTo("remote:locked");
  requestChatQuote("remote:locked", { kind: "text", text: "blocked" }); await paint();
  await open(q(".generated-image-preview"));
  check(!menu("引用图片") && !reads.some(item => item.id === "remote:locked"), "remote image access");
  check(!count(), "remote gate");
  await switchTo("s");
  check(count() === 6 && draft.readLiveDraft() === "已有问题", "cached draft not restored");
  const echo = optimisticUserMessage("echo", "已有问题", draft.draftSnapshot(draft.value).fileReferences);
  check(promptAttachmentsFromMessage(echo.attachments).at(-1).text === injected, "quote missing on edit or retry");
  await submit(); await paint();
  check(count() === 6 && draft.readLiveDraft() === "已有问题" && sent.length === 1, "rejected send lost draft");
  reject = false;
  await submit(); await paint();
  const payload = sent.at(-1);
  check(payload.text === "已有问题" && payload.attachments.length === 7 && payload.attachments.at(-1).text === injected, "quote entered routing text");
  check(payload.attachments.some(a => a.path === ref && a.quoted) && payload.attachments.some(a => a.path === "/repo/out.png" && a.quoted), "lost image source");
  check(!JSON.stringify(payload).includes("base64") && !count() && !draft.readLiveDraft(), "payload bytes or draft not cleared");
  check(history.navigate("older"), "history unavailable"); await paint();
  check(count() === 6 && draft.readLiveDraft() === "已有问题", "history turned references into text");
  history.navigate("newer"); await paint();
  useAppStore.getState().applyQueueChanged({ sessionId: "s", entries: [{ sessionId: "s", id: "queued", content: payload.text,
    attachments: payload.attachments, position: 0, createdAt: now }] });
  useAppStore.getState().editQueuedPrompt("queued"); await paint();
  check(count() === 6 && excerpts().at(-1) === injected && draft.readLiveDraft() === "已有问题", "queue edit lost references");
  app.unmount();
  return "passed";
};`;

test("quote a message, selection and original images, then switch, reject, send, recall and edit", {
  skip: process.platform === "linux" && !process.env.DISPLAY ? "Electron requires a display" : false,
}, async () => {
  const dir = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "quote-renderer-"));
  try {
    await build({ stdin: { contents: fixture, resolveDir: join(root, "apps/desktop/src"), loader: "tsx" },
      outfile: join(dir, "renderer.js"), bundle: true, platform: "browser", format: "esm", jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' }, loader: { ".woff2": "file", ".woff": "file", ".ttf": "file" },
      alias: { "@pi-desktop/i18n": join(root, "packages/i18n/src"), "@pi-desktop/shared": join(root, "packages/shared/src") },
      nodePaths: [join(root, "apps/desktop/node_modules")] });
    await writeFile(join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><div id="root"></div><script type="module" src="renderer.js"></script>');
    await writeFile(join(dir, "main.cjs"), `
const { app, BrowserWindow } = require("electron");
const path = require("node:path");
app.setPath("userData", path.join(__dirname, "profile"));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1000, height: 850,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  win.webContents.session.webRequest.onBeforeRequest({ urls: ["https://images.invalid/*"] }, (_details, respond) => respond({ cancel: true }));
  win.webContents.on("console-message", event => console.error(event.message));
  try {
    await win.loadFile(path.join(__dirname, "index.html"));
    console.log("QUOTE_PROBE " + await win.webContents.executeJavaScript("window.quoteProbe()"));
    app.exit(0);
  } catch (error) { console.error(error.stack || error); app.exit(1); }
});`);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout } = await promisify(execFile)(resolveElectronBinary(root).electronBinary, [join(dir, "main.cjs")], {
      env, timeout: 60_000, killSignal: "SIGKILL",
    });
    assert.match(stdout, /QUOTE_PROBE passed/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
