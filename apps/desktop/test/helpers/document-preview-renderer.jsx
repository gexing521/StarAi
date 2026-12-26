import React, { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { catalogs, flattenCatalog } from "@pi-desktop/i18n";
import { useAppStore } from "../../src/stores/app-store";
import { useOpenChatFileRef } from "../../src/hooks/use-preview-target";
import { FilesTab } from "../../src/components/workpanel/FilesTab";
import { Markdown } from "../../src/components/Markdown";
import { ChatFileChoiceDialog } from "../../src/components/ChatFileChoiceDialog";
import { api } from "../../src/lib/api";
import { SlotSessionProvider } from "../../src/plugins/renderer-slots/use-slots";
import { ToolRow } from "../../src/features/chat/transcript/ToolRow";
import { GeneratedImages } from "../../src/features/chat/transcript/GeneratedImages";
import { AssistantErrorMessage } from "../../src/features/chat/transcript/shared";
import { TranscriptDisclosureProvider } from "../../src/features/chat/transcript/disclosure";
import "../../src/styles/globals.css";

// Loaded by the document test in place of src/main.tsx; everything below
// the outer chat button is the actual click hook, store and file surface.
await i18n.use(initReactI18next).init({ lng: "en", keySeparator: false,
  resources: { en: { translation: flattenCatalog(catalogs.en) } }, interpolation: { escapeValue: false } });
const answer = "See `order_service.go`, missing_order.go and `unique_order.go:2`. [Explicit](missing_order.go)";
function Probe({ source = answer, owner = "", streaming = false }) {
  const open = useOpenChatFileRef();
  const panel = useAppStore((s) => s.workPanelOpen);
  return <>
    <button id="open" onClick={(event) => open(event.currentTarget.value)}>Open</button>
    <SlotSessionProvider sessionId={owner}>
      <div id="answer"><Markdown source={source} streaming={streaming} /></div>
    </SlotSessionProvider>
    {panel && <FilesTab />}
    <ChatFileChoiceDialog />
  </>;
}
const root = document.getElementById("root");
Object.assign(root.style, { display: "flex", flexDirection: "column", height: "100vh" });
const view = createRoot(root);
const select = (sessionId, path) => flushSync(() => useAppStore.setState({
  sessions: [{ id: sessionId, projectPath: path }], activeSessionId: sessionId,
  workspace: path ? { path, name: "Project" } : null, workPanelFileRequest: null,
}));
select("temporary");
flushSync(() => view.render(<StrictMode><Probe /></StrictMode>));
const node = (selector) => document.querySelector(selector);
const body = () => node(".file-viewer-body")?.innerText ?? "";
const next = () => node('[aria-label="Next page"]').click();
const frame = () => new Promise(requestAnimationFrame);
async function until(predicate, label) {
  const end = performance.now() + 6000;
  while (performance.now() < end) {
    if (predicate()) return;
    await frame();
  }
  throw new Error(label + ": " + document.body.innerText.slice(0, 400));
}
window.probe = async ({ scratch, external, project }) => {
  const csp = node('meta[http-equiv="Content-Security-Policy"]').content;
  if (csp.includes("unsafe-eval") || !csp.includes("connect-src 'self';")) throw Error("Missing production CSP");
  const workers = new Set();
  window.Worker = class extends Worker {
    constructor(...args) { super(...args); workers.add(this); }
    terminate() { workers.delete(this); super.terminate(); }
  };
  const revoked = new Set();
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.revokeObjectURL = (url) => { revoked.add(url); revoke(url); };
  const open = (path) => {
    console.log("Opening", path.split(/[\\/]/).at(-1));
    node("#open").value = path;
    node("#open").click();
  };
  open(external);
  await until(() => body().includes("星光") && node(".document-paper img")?.naturalWidth === 1, "Word image");
  if (node(".document-paper").clientWidth < 150 || node(".document-scroll").clientHeight < 100) throw Error("No paper");
  const wordImage = node(".document-paper img").src;
  if (workers.size) throw Error("Word parser survived its result");
  node('[aria-label="Open with default application"]').click();
  open(scratch + "/演示.pptx");
  await until(() => body().includes("Slide A"), "first slide");
  if (!revoked.has(wordImage)) throw Error("Word image was not released");
  next();
  await until(() => body().includes("Slide B"), "second slide");
  open(scratch + "/数据.xlsx");
  await until(() => body().includes("First value"), "first sheet");
  const sheets = node("select");
  sheets.value = "1";
  sheets.dispatchEvent(new Event("change", { bubbles: true }));
  await until(() => body().includes("Second value"), "second sheet");
  open(scratch + "/rows.csv");
  await until(() => node("td")?.textContent === "One, two", "CSV");
  next();
  await until(() => node("td")?.textContent === "Last row", "CSV pagination");
  open(scratch + "/rows.tsv");
  await until(() => node("td + td")?.textContent === "TSV", "TSV");
  // file: requests are not consistently listed in Chromium Resource Timing.
  const maps = new Map();
  window.XMLHttpRequest = class extends XMLHttpRequest {
    open(method, url, ...args) {
      super.open(method, url, ...args);
      this.addEventListener("readystatechange", () => {
        if (this.readyState === 4 && url.endsWith(".bcmap")) maps.set(url, this.response?.byteLength);
      });
    }
  };
  open(scratch + "/sample.pdf");
  await until(() => node("canvas:not([hidden])"), "PDF");
  const canvas = node("canvas");
  const pixel = canvas.getContext("2d").getImageData(25, 25, 1, 1).data;
  if (pixel[0] !== 255 || pixel[1] !== 0 || !pixel[3]) throw Error("PDF was not painted: " + pixel);
  if (workers.size !== 1) throw Error("Expected a real PDF worker");
  next();
  await until(() => node("canvas:not([hidden])") && node("canvas") !== canvas, "PDF second page");
  const page = node("canvas");
  const data = page.getContext("2d").getImageData(0, 0, page.width, page.height).data;
  if (!data.some((value, i) => i % 4 === 0 && value < 128)) throw Error("No text painted on PDF page two");
  const map = new URL("./document-assets/cmaps/UniGB-UCS2-H.bcmap", document.baseURI);
  if (!maps.get(map.href)) throw Error("Missing local PDF CMap: " + JSON.stringify([...maps]));
  open(scratch + "/notes.md");
  await until(() => node(".file-viewer-markdown h1")?.textContent === "Notes", "Markdown");
  if (workers.size) throw Error("PDF worker survived navigation");
  if (node(".file-viewer-markdown :is(audio,video,img[src^=http])")) throw Error("Network media");
  open(scratch + "/broken.docx");
  await until(() => body().includes("damaged"), "invalid");
  node(".file-viewer-body button").click();
  open(scratch + "/locked.docx");
  await until(() => body().includes("Encrypted"), "encrypted");
  open(scratch + "/large.pdf");
  await until(() => node("canvas:not([hidden])"), "PDF above 20 MiB");
  open(scratch + "/large.docx");
  await until(() => body().includes("Large Word sample"), "range-based Office archive");
  open(scratch + "/large.png");
  await until(() => node(".file-viewer-body img")?.naturalWidth === 1, "large streamed image");
  open(scratch + "/large.log");
  await until(() => body().includes("start log"), "first page of large text");
  const textSlider = node('.file-viewer-body input[type="range"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(textSlider, textSlider.max);
  textSlider.dispatchEvent(new Event("input", { bubbles: true }));
  await until(() => body().includes("end log"), "last page of large text");
  const find = async query => {
    if (!node(".file-viewer-search-input")) {
      node(".file-viewer").dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }));
      await until(() => node(".file-viewer-search-input"), "file search");
    }
    const input = node(".file-viewer-search-input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  open(scratch + "/long.ts");
  await until(() => node('.file-viewer-line[data-line="1"]'), "first code page");
  await find("match-after-page-boundary");
  await until(() => node('[data-line="5601"] mark.is-current'), "search navigates past line 5000");
  node('[aria-label="Previous page"]').click();
  await until(() => !node('[data-line="5601"]') && node(".file-viewer-line"), "manual page change");
  next();
  await until(() => node('[data-line="5601"] mark.is-current'), "manual return");
  open(scratch + "/tree.json");
  await until(() => node(".json-tree-more-btn"), "large JSON");
  node(".json-tree-toggle").click();
  await find("needle-in-tail");
  await until(() => node(".json-tree-row.is-match")?.innerText.includes("needle-in-tail"), "late nested JSON value");
  if (node(".json-tree-more-btn") || !body().includes("123")) throw Error("wrong JSON match index");
  open(scratch + "/slow.docx");
  await until(() => node(".file-viewer-path")?.textContent.includes("slow.docx"), "slow read started");
  open(scratch + "/rows.tsv");
  await until(() => node("td + td")?.textContent === "TSV", "replacement");
  window.finishProbe = async () => {
    await frame();
    await frame();
    if (node("td + td")?.textContent !== "TSV") throw Error("Late Word read replaced TSV");
    select("other");
    await until(() => !node(".file-viewer"), "different temporary session");
    const resolve = api.fsResolveRef;
    const lookups = [];
    api.fsResolveRef = (...args) => { lookups.push(args); return resolve(...args); };
    const render = (source, owner = "", streaming = false) => flushSync(() =>
      view.render(<StrictMode><Probe source={source} owner={owner} streaming={streaming} /></StrictMode>));
    render(answer, "", true);
    select("project", project);
    const unique = '#answer a[href="unique_order.go#L2"]';
    await until(() => node(unique), "unique nested filename");
    if (node('#answer a[href="order_service.go"]') || node("#answer code")?.textContent !== "order_service.go") {
      throw Error("Ambiguous inline code must not be a link");
    }
    const links = document.querySelectorAll('#answer a[href="missing_order.go"]');
    if (links.length !== 1 || links[0].textContent !== "Explicit") throw Error("Only explicit missing link should remain");
    render(answer + "\n\nAgain: unique_order.go", "", true);
    await until(() => node('#answer a[href="unique_order.go"]'), "reused filename after streaming");
    if (lookups.length !== 3 || lookups.some(([, id]) => id !== "project")) throw Error("Unexpected filename lookups");
    const scroll = Element.prototype.scrollIntoView;
    let line;
    Element.prototype.scrollIntoView = function (...args) {
      if (this.matches(".file-viewer-line")) line = this.dataset.line;
      return scroll.apply(this, args);
    };
    node(unique).click();
    await until(() => body().includes("unique source"), "nested Go source");
    await until(() => line === "2", "scroll to Go line 2");
    Element.prototype.scrollIntoView = scroll;
    if (lookups.filter(([name]) => name === "unique_order.go").length !== 2) throw Error("Click must resolve again");
    select("other");
    if (node(unique)) throw Error("Verified link leaked to another session");
    lookups.length = 0;
    render("`unique_order.go:2`", "remote:other");
    await frame();
    if (node(unique) || lookups.length) throw Error("Remote pane queried a local filename");
    const delayed = Promise.withResolvers();
    let ready = false;
    api.fsResolveRef = async (...args) => {
      const result = await resolve(...args);
      if (args[1] === "project" && result.match) { ready = true; await delayed.promise; }
      return result;
    };
    flushSync(() => useAppStore.setState({ sessions: [{ id: "other" }, { id: "project", projectPath: project }] }));
    render("`unique_order.go:2`", "project");
    await until(() => ready, "retained pane used its own project");
    render("`unique_order.go:2`", "other");
    delayed.resolve();
    await frame();
    await frame();
    if (node(unique)) throw Error("Late result leaked across panes");
    render("");
    select("budget");
    const checked = [];
    api.fsResolveRef = async (name) => { checked.push(name); return { match: null }; };
    render(Array.from({ length: 40 }, (_, i) => `file_${i}.go`).join("\n\n"));
    await until(() => checked.length >= 32, "message filename budget");
    if (checked.length !== 32) throw Error("Filename budget reset between blocks");
    api.fsResolveRef = resolve;
    render("[Earlier export](exports/project.docx)");
    select("project", project);
    node("#answer a").click();
    await until(() => node(".chat-file-choices button"), "missing project link through main IPC");
    if (useAppStore.getState().workPanelFileRequest) throw Error("Alternative opened without confirmation");
    node(".chat-file-choices button").click();
    await until(() => body().includes("Project contents"), "confirmed project file");
    return node(".file-viewer-path").textContent;
  };
};

window.probeUhd = async path => {
  select("temporary");
  const message = { toolName: "GenerateImages", toolResult: { details: {
    kind: "generated-images", results: [{ status: "succeeded", index: 0, path, mimeType: "image/png", requestedResolution: "4K" }],
  } } };
  flushSync(() => view.render(<StrictMode><GeneratedImages message={message} /></StrictMode>));
  await until(() => node(".generated-image-preview img")?.naturalWidth === 3840, "UHD result in chat");
  if (!node(".generated-image-preview img").src.startsWith("pi-media://preview/")) throw Error("Expected large image stream");
  node(".generated-image-preview").click();
  await until(() => node(".generated-image-pixels")?.textContent === "3840 × 2160", "UHD pixel dimensions");
  node(".generated-image-viewer-header a[download]").click();
  node(".generated-image-viewer-header button").click();
};

window.probeMedia = async project => {
  select("project", project);
  useAppStore.setState({ pluginViews: [{ pluginId: "pi.file-manager", viewId: "manager" }] });
  const render = source => flushSync(() => view.render(<StrictMode><Probe source={source} owner="project" /></StrictMode>));
  render("[Video](clip%20one.mp4)\n\n![Sound](sound.wav)");
  const verify = async (selector, video) => {
    await until(() => node(selector)?.readyState >= 1, "missing metadata " + selector);
    const media = node(selector);
    if (!media.controls || media.autoplay || !media.src.startsWith("pi-media://preview/")) throw Error("bad player");
    if (video && (media.videoWidth !== 96 || media.videoHeight !== 64)) throw Error("wrong video");
    media.muted = true;
    await media.play();
    await until(() => media.currentTime > 0, "play " + selector);
    media.pause();
    const target = video ? 1.5 : media.duration - 2;
    if (!video && target < 3000) throw Error("audio was truncated");
    media.currentTime = target;
    await until(() => !media.seeking && Math.abs(media.currentTime - target) < 0.2 && media.readyState >= 2, "seek " + selector);
  };
  await verify("#answer video", true);
  await verify("#answer audio", false);
  node("#answer a").click();
  await verify(".file-viewer-video", true);
  node("#open").value = "sound.wav";
  node("#open").click();
  await verify(".file-viewer-audio", false);
  render('<video controls src="clip%20one.mp4"></video>\n\n<audio controls><source src="sound.wav" type="audio/wav"></audio>');
  await verify("#answer video", true);
  await verify("#answer audio", false);
  const outside = project + "/../private.wav";
  const passive = await api.fsReadMediaUrl(outside, "audio/wav", "project", true);
  if (passive.kind !== "unsupported") throw Error("passive external read");
  render("[Large project log](huge.log)");
  node("#answer a").click();
  await until(() => body().includes("project log"), "project click opens paged viewer");
  render("No more media.");
  await until(() => !node("#answer :is(video,audio)"), "media cleanup");
};

window.probeRecovery = async () => {
  const error = { code: "MUTATION_RETRY_BUDGET_EXHAUSTED", message: "edit diagnostic" };
  const messages = [];
  useAppStore.setState({ sendPrompt: async text => { messages.push(text); } });
  flushSync(() => view.render(<TranscriptDisclosureProvider>
    <ToolRow message={{ id: "shell", role: "tool", createdAt: 1, toolName: "Bash", toolStatus: "error",
      toolArgs: { command: "grep missing file" }, toolResult: { details: { exitCode: 1, stderr: "shell diagnostic" } } }} />
    <AssistantErrorMessage message={{ id: "paused", role: "assistant", status: "error", error }} />
  </TranscriptDisclosureProvider>));
  if (!node(".tool-row-issue") || node(".tool-chip.is-error,.tool-row-state.is-error") ||
      node(".tool-row-header").innerText.includes("Failed") || document.body.innerText.includes(error.code) ||
      document.body.innerText.includes("diagnostic")) {
    throw Error("unexpected collapsed failure state");
  }
  node(".tool-row-header").click();
  await until(() => node(".tool-row-exit")?.textContent === i18n.t("chat.toolChipExit", { count: 1 }) &&
    document.body.innerText.includes("shell diagnostic"),
    "expanded command shows exit code and stderr");
  node(".message-error-toggle").click();
  await until(() => document.body.innerText.includes(error.code) && document.body.innerText.includes(error.message), "edit details");
  node(".message-error .primary").click();
  if (messages.length !== 1 || !messages[0]) throw Error("no continue action");
};
