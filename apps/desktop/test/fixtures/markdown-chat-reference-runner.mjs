import assert from "node:assert/strict";
import { realpath, rename } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, ipcMain } from "electron";
import { resolveChatFileRefResult } from "@pi-desktop/host-runtime";
import { IPC } from "@pi-desktop/shared/protocol";

const dir = await realpath(process.env.PI_CHAT_FIXTURE);
app.setPath("userData", join(dir, "profile"));
if (process.platform === "darwin") app.setActivationPolicy("prohibited");
let roots = { project: [{ path: dir, name: "fixture", primary: true }] };
const requests = [], reveals = [], urls = [], nativeNavigations = [];
const listen = (channel, fn) => ipcMain.handle(channel, async (_event, input) => ({ ok: true, data: await fn(input) }));
listen(IPC.invoke.fsResolveRef, async input => {
  requests.push(input);
  return resolveChatFileRefResult(input.ref, roots, input);
});
listen(IPC.invoke.fsReveal, input => reveals.push(input.path));
listen(IPC.invoke.browserOpenExternal, input => urls.push(input.url));

async function run() {
  const win = new BrowserWindow({ show: false, width: 900, height: 650, webPreferences: {
    sandbox: true, contextIsolation: true, backgroundThrottling: false,
    preload: fileURLToPath(new URL("../../out/preload/index.cjs", import.meta.url)),
  } });
  const wc = win.webContents;
  wc.setWindowOpenHandler(({ url }) => { nativeNavigations.push(url); return { action: "deny" }; });
  wc.on("will-navigate", (event, url) => { nativeNavigations.push(url); event.preventDefault(); });
  wc.session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_details, callback) => callback({ cancel: true }));
  const evaluate = source => wc.executeJavaScript(source);
  async function waitFor(condition, description) {
    const deadline = Date.now() + 8000;
    while (!await condition()) {
      if (Date.now() > deadline) throw Error(`Timed out: ${description}; ${JSON.stringify({ requests, reveals, urls, state: await evaluate("window.chatResult?.()") })}`);
      await delay(25);
    }
  }
  async function click(selector, label, button = "left") {
    const point = await evaluate(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(el => el.textContent === ${JSON.stringify(label)});
      if (!el) throw Error('Control not found: ' + ${JSON.stringify(label)});
      el.scrollIntoView({ block: 'nearest' });
      // The bounding box of a wrapped inline path can put its center between lines.
      for (const r of el.getClientRects()) {
        const x = (Math.max(r.left, 0) + Math.min(r.right, innerWidth)) / 2;
        const y = (Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2;
        if (el.contains(document.elementFromPoint(x, y))) return { x, y };
      }
      throw Error('No visible click target: ' + el.outerHTML);
    })()`).catch(async error => {
      const state = await evaluate('document.body.innerText.slice(0, 1400)');
      throw Error(`No visible ${selector} for "${label}" in ${state}`, { cause: error });
    });
    for (const type of ["mousePressed", "mouseReleased"]) {
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", { type, ...point, button, clickCount: 1 });
    }
  }
  await win.loadFile(join(dir, "index.html"));
  wc.debugger.attach("1.3");
  await waitFor(() => evaluate('document.querySelector("a") !== null'), "production Markdown");
  const literal = "docs/report.md#L12";
  await click("a", "open report");
  await waitFor(() => evaluate("Boolean(chatResult().file)"), "work panel file");
  const { path, line, column } = await evaluate("chatResult().file");
  assert.deepEqual([path, line, column], [literal, 7, 2]);
  await click("a", "open report", "right");
  await waitFor(() => evaluate('Boolean(document.querySelector(".context-menu.is-open [data-context-menu-item=reveal-in-folder]"))'), "positioned file menu");
  const reveal = process.platform === "darwin" ? "Reveal in Finder"
    : process.platform === "win32" ? "Reveal in File Explorer" : "Show in folder";
  await click('[role="menuitem"][data-context-menu-item="reveal-in-folder"]', reveal);
  await waitFor(() => reveals.length, "reveal boundary");
  assert.deepEqual(reveals, [join(dir, literal)]);
  await click("strong", "docs/label.md");
  await waitFor(() => urls.length, "web boundary");
  assert.deepEqual(urls, ["https://example.invalid/doc"]);
  await click("a", "missing");
  await waitFor(() => evaluate('chatResult().toast === "No file matches docs/missing.md"'), "missing-file notice");
  await click("a", "rejected");
  assert.deepEqual(requests.map(({ ref, literalPath }) => [ref, literalPath]), [[literal, true], [literal, true], ["docs/missing.md", true]]);
  const name = "bike_rides_bajie_on_train.html";
  for (const [label, ref] of [["plain HTML", "first.html"], [name, name], ["computer output", "docs/second.htm"]]) {
    const before = requests.length;
    await click("a", label);
    await waitFor(() => requests.length === before + 1, `resolve ${label}`);
    assert.equal(requests.at(-1).ref, ref);
    assert.equal(requests.at(-1).sessionId, "chat-fixture");
    await waitFor(async () => (await evaluate("chatResult().pages")).includes(join(dir, ref)), `side browser tab for ${ref}`);
  }
  await click("a", "PDF output");
  await waitFor(() => evaluate('chatResult().file?.path === "docs/报告 one.pdf"'), "document tab");
  await click("code", "docs/plans/design.html");
  const known = join(dir, "client/docs/plans/design.html");
  await waitFor(async () => (await evaluate("chatResult().pages")).includes(known), "historical inline reference via preview");
  assert.deepEqual(requests.at(-1).evidence, [known.replaceAll("\\", "/")]);
  await click("a", "choose a report");
  await waitFor(() => evaluate('document.querySelectorAll(".chat-file-choices button").length === 2'), "two safe choices");
  await click("button", "Cancel");
  await waitFor(() => evaluate('!document.querySelector(".chat-file-choice")'), "choice cancelled");
  assert.equal(await evaluate("chatResult().file.path"), "docs/报告 one.pdf");
  await click("a", "choose a report");
  await waitFor(() => evaluate('document.querySelectorAll(".chat-file-choices button").length === 2'), "choice reopened");
  await click("button", join(dir, "vendor/cases/report.pdf"));
  await waitFor(() => evaluate('chatResult().file?.path === "vendor/cases/report.pdf"'), "chosen file");
  assert.equal(requests.at(-1).ref, join(dir, "vendor/cases/report.pdf"));
  await click("a", "moved report");
  await waitFor(() => evaluate('document.querySelectorAll(".chat-file-choices button").length === 1'), "single moved candidate");
  assert.equal(await evaluate("chatResult().file.path"), "vendor/cases/report.pdf");
  const relocated = join(dir, "client/报告 one.pdf");
  await rename(join(dir, "docs/报告 one.pdf"), relocated);
  await click("button", "Continue searching");
  await waitFor(async () => (await evaluate('document.querySelector(".chat-file-choices button")?.textContent')) === relocated, "fresh search");
  assert.equal(requests.at(-1).search, "extended");
  assert.equal(await evaluate("chatResult().file.path"), "vendor/cases/report.pdf");
  await click("button", relocated);
  await waitFor(() => evaluate('chatResult().file?.path === "client/报告 one.pdf"'), "confirmed relocated file");
  assert.equal(requests.at(-1).ref, relocated);
  assert.equal(requests.at(-1).suggestMoved, undefined);
  const oldPath = `${dir.replaceAll("\\", "/")}/old/archived data.csv`;
  await click("code", oldPath);
  await waitFor(() => evaluate('!!document.querySelector(".chat-file-choice")'), "missing absolute path");
  await click("button", "Cancel");
  await waitFor(() => evaluate('!document.querySelector(".chat-file-choice")'), "lookup dismissed");
  assert.equal(await evaluate("chatResult().draft"), null);
  await click("code", oldPath);
  await waitFor(() => evaluate('!!document.querySelector(".chat-file-choice")'), "missing file actions");
  await click("button", "Draft a search request");
  await waitFor(() => evaluate('chatResult().draft?.text.includes("archived data.csv")'), "unsent recovery request");
  assert.equal(await evaluate("chatResult().draft.appendMention"), true);
  assert.ok(!(await evaluate("chatResult().draft.text")).includes(dir));
  await evaluate("window.clearLookupDraft()");
  await click("a", "missing output");
  await waitFor(() => evaluate('chatResult().toast === "No file matches no-page.html"'), "missing output feedback");
  const before = requests.length;
  await click("a", "blocked HTML");
  await waitFor(() => evaluate('chatResult().toast === "Could not check this file reference."'), "invalid link feedback");
  assert.equal(requests.length, before);
  roots = { scratch: join(dir, "scratch", "chat-fixture") };
  const version = "artifacts/.versions/bike_zhu_bajie_train_001.html";
  const preview = join(roots.scratch, "bike_pig_train.html");
  await click("a", "bike_zhu_bajie_train.html");
  await waitFor(async () => (await evaluate("chatResult().pages")).includes(preview), "last written and previewed page");
  assert.equal(requests[before].ref, version);
  assert.equal(requests.at(-1).sessionId, "chat-fixture");
  assert.equal(requests.length, before + 2);
  const previousPages = await evaluate("chatResult().pages");
  await click("a", "bike_rides_bajie_steps_train.html");
  await waitFor(() => evaluate('window.deliveryNotice?.includes("draft")'), "missing file recovery offer");
  assert.equal(await evaluate("chatResult().draft"), null);
  await evaluate("window.acceptDraft = true");
  await click("a", "bike_rides_bajie_steps_train.html");
  await waitFor(() => evaluate('chatResult().draft?.text.includes("file")'), "reviewable retry draft");
  const draft = await evaluate("chatResult().draft");
  assert.equal(draft.sessionId, "chat-fixture");
  assert.equal(draft.appendMention, true);
  assert.doesNotMatch(draft.text, /qw-file|artifacts\/\.versions/);
  assert.deepEqual(await evaluate("chatResult().pages"), previousPages);
  await evaluate("window.acceptDraft = false");
  await click("a", "Download");
  await waitFor(() => evaluate('window.deliveryNotice?.includes("real-report.pdf")'), "real output choice");
  assert.notEqual(await evaluate("chatResult().file?.path"), join(roots.scratch, "real-report.pdf"));
  await evaluate("window.acceptDraft = true");
  await click("a", "Download");
  await waitFor(async () => (await evaluate("chatResult().file?.path")) === join(roots.scratch, "real-report.pdf"), "confirmed PDF");
  assert.deepEqual(urls, ["https://example.invalid/doc"]);
  assert.deepEqual(nativeNavigations, []);
  wc.debugger.detach(); win.destroy();
}

app.whenReady().then(run).then(() => { console.log("Chat destination user path passed"); app.exit(0); }, error => { console.error(error); app.exit(1); });
