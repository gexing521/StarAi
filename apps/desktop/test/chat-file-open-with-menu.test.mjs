/**
 * A file the conversation already recognised is a file the user can act on.
 *
 * HTML references have explicit open destinations in their context menu. Each
 * destination goes through the same completion as a click, so a shorthand that
 * resolves to nothing cannot open a different file (ADR 0262/0263).
 *
 * The destination half is asserted behaviorally: the real hooks run against a
 * recorded store and stubbed host replies, because the contract is the resolved
 * address handed to each destination, not the shape of the menu.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { readTranscriptSource } from "./helpers/source-contracts.mjs";

const read = (relative) => readFileSync(new URL(relative, import.meta.url), "utf8");

/** Compile one desktop module and evaluate it against the given mocks. */
function loadModule(relative, imports) {
  const file = new URL(relative, import.meta.url);
  const { outputText } = ts.transpileModule(read(relative), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: file.pathname,
  });
  const module = { exports: {} };
  new Function("require", "exports", "module", outputText)(
    (id) => {
      assert.ok(Object.hasOwn(imports, id), `unmocked dependency: ${id}`);
      return imports[id];
    },
    module.exports,
    module,
  );
  return module.exports;
}

const calls = {
  tabs: [],
  files: [],
  urls: [],
  defaultBrowsers: [],
  toasts: [],
  resolved: [],
  resolveOptions: [],
  menus: [],
  reveals: [],
  revealDirs: [],
  openDirs: [],
  quotes: [],
  addedToChat: [],
  savedAs: [],
};

let revealFails = false;

const state = {
  sessions: [],
  workspace: { path: "C:/project" },
  activeSessionId: "session-1",
  pluginViews: [
    { pluginId: "pi.file-manager", viewId: "manager" },
    { pluginId: "pi.browser", viewId: "browser" },
  ],
  openFileInWorkPanel: (...args) => calls.files.push(args),
  openUrlInWorkPanel: (...args) => calls.urls.push(args),
  openWorkPanelTab: (tab) => calls.tabs.push(tab),
  showToast: (...args) => calls.toasts.push(args),
};
const useAppStore = Object.assign(
  (selector) => selector(state),
  {
    getState: () => state,
    setState: (update) => Object.assign(state, update),
  },
);

let nextMatch = null;
let clipboardFails = false;
const copied = [];

/*
  The hooks read `navigator.clipboard` off the global, exactly as the app does,
  so what a copy claims is asserted against what actually reached the clipboard.
*/
Object.defineProperty(globalThis, "navigator", {
  value: {
    clipboard: {
      writeText: async (value) => {
        if (clipboardFails) throw new Error("clipboard refused");
        copied.push(value);
      },
    },
  },
  configurable: true,
});
const translate = () => ({
  t: (key, values) => `${key}:${values?.name ?? ""}`,
});
const sharedPackage = await import("@pi-desktop/shared");

const previewTarget = loadModule("../src/hooks/use-preview-target.ts", {
  react: React,
  "react-i18next": { useTranslation: translate },
  "@pi-desktop/shared": sharedPackage,
  "../stores/app-store": { useAppStore },
  "./use-chat-session-capability": { useChatSessionCapability: () => true },
  "../lib/remote-session-safety": loadModule("../src/lib/remote-session-safety.ts", {}),
  "../plugins/renderer-slots/use-slots": { useSlotSessionId: () => "" },
  "../lib/api": {
    api: {
      listPluginViews: async () => state.pluginViews,
      listPlugins: async () => ({ plugins: [] }),
      fsOpen: async (path, mimeType, sessionId) =>
        calls.defaultBrowsers.push([path, mimeType, sessionId]),
      fsSaveAs: async (path, mimeType, sessionId) => {
        calls.savedAs.push([path, mimeType, sessionId]);
        return { canceled: false, savedPath: `/Downloads/${path.split(/[\\/]/).at(-1)}`, fileName: path.split(/[\\/]/).at(-1) };
      },
      fsAddToChat: async (path, sessionId, allowDirectory) => {
        calls.addedToChat.push([path, sessionId, allowDirectory]);
        return {
          kind: "file",
          file: {
            path,
            name: path.split(/[\\/]/).at(-1) || "file",
            kind: "file",
            mimeType: "text/csv",
            size: 128,
            localReference: "00000000-0000-4000-8000-000000000099",
          },
        };
      },
      fsReveal: async (path, sessionId) => {
        if (revealFails) throw new Error("reveal refused");
        calls.reveals.push([path, sessionId]);
      },
      fsRevealDirectory: async (path, sessionId) => {
        if (revealFails) throw new Error("reveal dir refused");
        calls.revealDirs.push([path, sessionId]);
      },
      fsOpenDirectory: async (path, sessionId) => {
        if (revealFails) throw new Error("open dir refused");
        calls.openDirs.push([path, sessionId]);
      },
      fsResolveRef: async (ref, _sessionId, options) => {
        calls.resolved.push(ref);
        calls.resolveOptions.push(options);
        return typeof nextMatch === "function" ? nextMatch(ref) : { match: nextMatch };
      },
    },
  },
  "../lib/chat-links": loadModule("../src/lib/chat-links.ts", {
    "@pi-desktop/shared": sharedPackage,
    "./chat-link-scanner.ts": loadModule("../src/lib/chat-link-scanner.ts", {
      "@pi-desktop/shared": sharedPackage,
      "./render-diagnostics.ts": { beginRenderDiagnostic: () => () => {} },
    }),
    "./render-diagnostics.ts": { beginRenderDiagnostic: () => () => {} },
  }),
  "../lib/open-http-url": { openHttpUrl: (...args) => calls.urls.push(args) },
  "../lib/chat-quote": { requestChatQuote: (...args) => calls.quotes.push(args) },
  "../lib/work-panel-tabs": loadModule("../src/lib/work-panel-tabs.ts", {}),
});

const nativeCapability = loadModule("../src/hooks/use-chat-session-capability.ts", {
  "../lib/remote-session-safety": loadModule("../src/lib/remote-session-safety.ts", {}),
  "../plugins/renderer-slots/use-slots": { useSlotSessionId: () => "" },
  "../stores/app-store": { useAppStore },
});

const { useChatFileMenu, useChatFileMenuItems } = loadModule(
  "../src/hooks/use-chat-file-menu.tsx",
  {
    react: React,
    "react/jsx-runtime": jsxRuntime,
    "react-i18next": { useTranslation: translate },
    "../components/icons": {
      IconBrowser: () => null,
      IconChat: () => null,
      IconCopy: () => null,
      IconDownload: () => null,
      IconExternal: () => null,
      IconFileText: () => null,
      IconFolderOpen: () => null,
      IconGlobe: () => null,
      IconImage: () => null,
    },
    "@pi-desktop/shared": sharedPackage,
    "../lib/chat-links": {
      isHtmlFilePath: (path) => /\.html?$/i.test(path),
    },
    "../components/ContextMenu": {
      useContextMenu: () => ({
        contextMenu: null,
        openContextMenu: (_event, request) => calls.menus.push(request),
        closeContextMenu: () => {},
      }),
    },
    "./use-preview-target": previewTarget,
    "./use-chat-session-capability": nativeCapability,
    "../plugins/renderer-slots/use-slots": { useSlotSessionId: () => state.activeSessionId },
    "../lib/chat-quote": { requestChatQuote: () => assert.fail("only images can be quoted") },
  },
);

const flush = () => new Promise((resolve) => setImmediate(resolve));

function reset(match) {
  Object.values(calls).forEach((list) => list.splice(0, list.length));
  nextMatch = match;
  clipboardFails = false;
  revealFails = false;
}

/** The match the main process reports for a file of the project's main folder. */
function projectMatch(overrides = {}) {
  return {
    root: "workspace",
    relativePath: "src/dir/a.ts",
    absolutePath: "C:/project/src/dir/a.ts",
    matchedBy: "exact-relative",
    projectRoot: { primary: true },
    ...overrides,
  };
}

/**
 * Render both hooks for one reference, then click it and run the menu item the
 * right-click would have offered. Both run inside a render, so no side effect
 * fires while React is rendering.
 */
async function openWithDestination(path, destination, writtenFiles = [], preview) {
  let open = null;
  function Harness() {
    open = previewTarget.useOpenChatFileRef();
    return null;
  }
  renderToStaticMarkup(React.createElement(previewTarget.TurnWrittenFiles.Provider,
    { value: { changes: writtenFiles, outputs: preview ? [{ ref: preview.ref, candidate: preview, previewed: true }] : [] } }, React.createElement(Harness)));
  assert.equal(typeof open, "function", "the hook returned a click handler");
  open(path, undefined, undefined, { destination });
  await flush();
}

test("a version retry never supersedes a match, a restriction or session ownership", async () => {
  const root = `/data/scratch/${state.activeSessionId}`;
  const ref = "artifacts/.versions/version_001.html";
  const preview = { root, ref, path: "final.html" };
  const written = [{ root, path: preview.path, state: "active", status: "added" }];
  const existing = projectMatch({ relativePath: ref, absolutePath: `C:/project/${ref}` });
  reset(existing);
  await openWithDestination(ref, "default-browser", written, preview);
  assert.deepEqual(calls.resolved, [ref]);
  assert.equal(calls.defaultBrowsers[0][0], existing.absolutePath);
  for (const [result, evidence] of [
    [{ match: null, reason: "outside-allowed-roots" }, preview],
    [{ match: null }, { ...preview, root: "/data/scratch/another" }],
    [{ match: null }, { ...preview, ref: "other.html" }],
  ]) {
    reset(() => result);
    await openWithDestination(ref, "default-browser", written, evidence);
    assert.deepEqual(calls.resolved, [ref]);
    assert.deepEqual(calls.defaultBrowsers, []);
  }
});

test("a missing scratch link opens the exact file recorded in this turn, not a basename match", async () => {
  const root = `/data/scratch/${state.activeSessionId}`;
  const ref = "/data/scratch/00000000-0000-4000-8000-000000000001/bird.html";
  const path = `${root}/bird.html`;
  const written = { root, path: "bird.html", status: "added", state: "active" };
  const resolve = candidate => ({ match: candidate === path ? {
    root: "scratch", absolutePath: path, relativePath: "bird.html", sessionScratch: true,
  } : null });
  reset(resolve);
  await openWithDestination(ref, "default-browser", [written]);
  assert.equal(calls.defaultBrowsers[0]?.[0], path);
  for (const records of [[], [{ ...written, path: "nested/bird.html" }], [{ ...written, state: "rolledBack" }], [written, { ...written, status: "deleted" }]]) {
    reset(resolve);
    await openWithDestination(ref, "default-browser", records);
    assert.deepEqual(calls.resolved, [ref]);
    assert.deepEqual(calls.defaultBrowsers, []);
  }
});

test("a local document click without a project bypasses the project-only manager", async () => {
  const previous = state.workspace;
  state.workspace = null;
  try {
    for (const absolutePath of [
      "C:\\Users\\demo\\报告.DOCX",
      "C:/Users/demo/报告.docx",
      "/Users/demo/报告.docx",
      "/tmp/data.csv",
      "/tmp/table.tsv",
      "/tmp/notes.md",
      "C:\\Users\\demo\\片段信息.txt",
      "/Users/demo/片段信息.txt",
      "/Users/demo/script.py",
      "/Users/demo/config.json",
      "/Users/demo/photo.png",
    ]) {
      reset({ root: "external", absolutePath, matchedBy: "exact-absolute" });
      await openWithDestination(absolutePath);
      assert.equal(calls.files[0]?.[0], absolutePath, absolutePath);
      assert.deepEqual(calls.tabs, [], absolutePath);
      assert.deepEqual(calls.toasts, [], absolutePath);
    }
  } finally {
    state.workspace = previous;
  }
});

test("Office and PDF project clicks use the host tab unless a destination is specified", async () => {
  for (const ext of ["docx", "pptx", "xlsx", "pdf"]) {
    const relativePath = `reports/结果.${ext}`;
    const match = projectMatch({ relativePath, absolutePath: `C:/project/${relativePath}` });
    reset(match);
    await openWithDestination(relativePath);
    assert.equal(calls.files[0]?.[0], relativePath);
    assert.deepEqual(calls.tabs, []);
    reset(match);
    await openWithDestination(relativePath, "file-manager");
    assert.equal(calls.tabs[0].location, relativePath);
    assert.deepEqual(calls.files, []);
    reset(match);
    await openWithDestination(relativePath, "default-browser");
    assert.equal(calls.defaultBrowsers[0][0], match.absolutePath);
    assert.deepEqual(calls.files, []);
  }
});

test("the HTML menu exposes preview and browser open destinations alongside Add to Chat and Download", () => {
  reset(projectMatch());
  let openFileMenu = null;
  function Harness() {
    openFileMenu = useChatFileMenu().openFileMenu;
    return null;
  }
  renderToStaticMarkup(React.createElement(Harness));
  openFileMenu({}, { path: "src/dir/a.html" });
  const menu = calls.menus[0].items;
  assert.deepEqual(menu.map((item) => item.id), [
    "add-to-chat",
    "open-with",
    "reveal-in-folder",
    "copy-full-path",
    "copy-relative-path",
    "download-file",
  ]);
  assert.equal(menu[1].label, "chat.openWith:");
  assert.deepEqual(
    menu[1].submenu.map((item) => [item.id, item.label]),
    [
      ["open-with-preview-panel", "chat.openWithPreviewPanel:"],
      ["open-with-file-manager", "chat.openWithFileManager:"],
      ["open-with-built-in-browser", "chat.openWithBuiltInBrowser:"],
      ["open-with-default-browser", "chat.openWithDefaultBrowser:"],
    ],
  );
});

test("every file type exposes Add to Chat, Open File, Reveal, Copy Path and Download; only safe deliverables offer default application", () => {
  reset(projectMatch());
  let openFileMenu = null;
  function Harness() {
    openFileMenu = useChatFileMenu().openFileMenu;
    return null;
  }
  renderToStaticMarkup(React.createElement(Harness));
  openFileMenu({}, { path: "docs/案 例.pdf" });
  assert.deepEqual(calls.menus[0].items.map((item) => item.id), [
    "add-to-chat",
    "open-in-panel",
    "open-with-default-application",
    "reveal-in-folder",
    "copy-full-path",
    "copy-relative-path",
    "download-file",
  ]);
  for (const path of ["src/script.sh", "cmd.exe", "src/a.ts", "project/dir"]) {
    openFileMenu({}, { path });
    assert.deepEqual(calls.menus.at(-1).items.map(item => item.id), [
      "add-to-chat",
      "open-in-panel",
      "reveal-in-folder",
      "copy-full-path",
      "copy-relative-path",
      "download-file",
    ]);
  }
});

test("Add to Chat attaches project files directly and mints scoped references for external files, while Download calls fsSaveAs", async () => {
  let itemsFor = null;
  function Harness() {
    itemsFor = useChatFileMenuItems();
    return null;
  }
  renderToStaticMarkup(React.createElement(Harness));

  // Project file: quotes workspace-relative chip directly.
  reset(projectMatch({ relativePath: "data/orders.csv", absolutePath: "C:/project/data/orders.csv" }));
  itemsFor({ path: "data/orders.csv" }).find((i) => i.id === "add-to-chat").onSelect();
  await flush();
  assert.deepEqual(calls.addedToChat, []);
  assert.deepEqual(calls.quotes, [["session-1", { kind: "file", path: "data/orders.csv", name: "orders.csv" }]]);

  // External file (e.g. Downloads CSV): calls fsAddToChat to grant scoped localReference.
  reset({
    root: "external",
    relativePath: "overdue_gift.csv",
    absolutePath: "/Users/tal/Downloads/overdue_gift.csv",
    matchedBy: "exact-absolute",
  });
  itemsFor({ path: "/Users/tal/Downloads/overdue_gift.csv" }).find((i) => i.id === "add-to-chat").onSelect();
  await flush();
  assert.deepEqual(calls.addedToChat, [["/Users/tal/Downloads/overdue_gift.csv", "session-1", true]]);
  assert.equal(calls.quotes[0][0], "session-1");
  assert.equal(calls.quotes[0][1].localReference, "00000000-0000-4000-8000-000000000099");

  // Download invokes fsSaveAs on the resolved path and confirms via toast.
  itemsFor({ path: "/Users/tal/Downloads/overdue_gift.csv" }).find((i) => i.id === "download-file").onSelect();
  await flush();
  assert.deepEqual(calls.savedAs, [["/Users/tal/Downloads/overdue_gift.csv", undefined, "session-1"]]);
  assert.deepEqual(calls.toasts.map(([message]) => message), ["chat.fileDownloaded:overdue_gift.csv"]);
});

test("the File Manager opens the resolved project or scratch path", async () => {
  reset(projectMatch({ relativePath: "page.html", absolutePath: "C:/project/page.html" }));
  await openWithDestination("page.html", "file-manager");
  assert.deepEqual(calls.resolved, ["page.html"]);
  assert.equal(calls.tabs[0].location, "page.html");

  reset({
    root: "scratch",
    relativePath: "page.html",
    absolutePath: "C:/data/scratch/session-1/page.html",
    matchedBy: "exact-relative",
  });
  await openWithDestination("page.html", "file-manager");
  assert.equal(calls.tabs[0].location, "C:/data/scratch/session-1/page.html");
});

test("HTML can open in the embedded or default browser at its resolved address", async () => {
  reset(projectMatch({ relativePath: "page.html", absolutePath: "C:/project/page.html" }));
  await openWithDestination("page.html", "built-in-browser");
  assert.deepEqual(calls.urls, [["C:/project/page.html"]]);

  await openWithDestination("page.html", "default-browser");
  assert.deepEqual(calls.defaultBrowsers, [
    ["C:/project/page.html", undefined, "session-1"],
  ]);
});

test("an unresolved HTML reference is reported and opened nowhere", async () => {
  reset(null);
  await openWithDestination("missing.html", "built-in-browser");
  assert.deepEqual(calls.tabs, []);
  assert.deepEqual(calls.files, []);
  assert.deepEqual(calls.urls, []);
  assert.deepEqual(calls.defaultBrowsers, []);
  assert.deepEqual(calls.toasts.map(([message]) => message), [
    "chat.fileRefMissing:missing.html",
  ]);
});

/** Select the Show in folder item the right-click offers for a reference. */
async function revealRef(path) {
  let items = null;
  function Harness() {
    items = useChatFileMenuItems()({ path });
    return null;
  }
  renderToStaticMarkup(React.createElement(Harness));
  const item = items.find((entry) => entry.id === "reveal-in-folder");
  assert.ok(item, "the reference offers Show in folder");
  assert.equal(item.label, "chat.revealFileInFolder:");
  item.onSelect();
  await flush();
}

test("Show in folder reveals the resolved absolute path", async () => {
  reset(projectMatch());
  await revealRef("a.ts");
  assert.deepEqual(calls.resolved, ["a.ts"]);
  assert.deepEqual(calls.reveals, [["C:/project/src/dir/a.ts", "session-1"]]);
  assert.deepEqual(calls.toasts, []);

  reset({
    root: "scratch",
    relativePath: "notes.md",
    absolutePath: "C:/data/scratch/session-1/notes.md",
    matchedBy: "exact-relative",
  });
  await revealRef("notes.md");
  assert.deepEqual(calls.reveals, [["C:/data/scratch/session-1/notes.md", "session-1"]]);
});

test("Show in folder reports a missing reference or a refused reveal", async () => {
  reset(null);
  await revealRef("missing.ts");
  assert.deepEqual(calls.reveals, []);
  assert.deepEqual(calls.toasts.map(([message]) => message), [
    "chat.fileRefMissing:missing.ts",
  ]);

  reset(projectMatch());
  revealFails = true;
  await revealRef("a.ts");
  assert.deepEqual(calls.reveals, []);
  assert.deepEqual(calls.toasts.map(([message]) => message), [
    "chat.fileRevealFailed:",
  ]);
});

/** Run one copy item of the reference menu on the reference it names. */
async function copyRef(path, kind) {
  let copy = null;
  let items = null;
  function Harness() {
    copy = previewTarget.useCopyChatFileRef();
    items = useChatFileMenuItems()({ path });
    return null;
  }
  renderToStaticMarkup(React.createElement(Harness));
  const id = kind === "absolute" ? "copy-full-path" : "copy-relative-path";
  const item = items.find((entry) => entry.id === id);
  assert.ok(item, "the reference offers the copy");
  copy(path, undefined, kind);
  await flush();
}

test("a project file copies its full address and its project-relative one", async () => {
  reset(projectMatch());
  copied.length = 0;
  await copyRef("src/dir/a.ts", "absolute");
  await copyRef("src/dir/a.ts", "relative");
  assert.deepEqual(copied, ["C:/project/src/dir/a.ts", "src/dir/a.ts"]);
  assert.deepEqual(
    calls.toasts.map(([message]) => message),
    ["chat.copied:", "chat.copied:"],
  );
});

test("a sibling folder file copies its full address and its own relative one", async () => {
  reset(
    projectMatch({
      relativePath: "lib/only-here.ts",
      absolutePath: "C:/project-second/lib/only-here.ts",
      projectRoot: { primary: false },
    }),
  );
  copied.length = 0;
  await copyRef("lib/only-here.ts", "absolute");
  await copyRef("lib/only-here.ts", "relative");
  assert.deepEqual(copied, [
    "C:/project-second/lib/only-here.ts",
    "lib/only-here.ts",
  ]);
});

test("a file outside the project has nothing relative to copy", async () => {
  reset({
    root: "scratch",
    relativePath: "notes.md",
    absolutePath: "C:/data/scratch/session-1/notes.md",
    matchedBy: "exact-relative",
  });
  copied.length = 0;
  await copyRef("notes.md", "absolute");
  await copyRef("notes.md", "relative");
  // The full address is still the file's own; the relative one is refused
  // instead of handing back the absolute path under that name.
  assert.deepEqual(copied, ["C:/data/scratch/session-1/notes.md"]);
  assert.deepEqual(
    calls.toasts.map(([message]) => message),
    ["chat.copied:", "chat.relativePathUnavailable:"],
  );
});

test("a refused clipboard reports itself", async () => {
  reset(projectMatch());
  copied.length = 0;
  clipboardFails = true;
  await copyRef("src/dir/a.ts", "absolute");
  assert.deepEqual(copied, []);
  assert.deepEqual(
    calls.toasts.map(([message]) => message),
    ["chat.copyFailed:"],
  );
});

const transcript = await readTranscriptSource();
const markdown = read("../src/components/Markdown.tsx");
const toolRow = read("../src/features/chat/transcript/ToolRow.tsx");
const toolDetails = read("../src/components/ToolDetails.tsx");
const shared = read("../src/features/chat/transcript/shared.tsx");

test("every transcript surface that names a file opens that item", () => {
  // The chip a user turn renders owns the same item its row does, next to the
  // thumbnail that names the same attachment a second way.
  assert.match(
    shared,
    /const \{ fileMenu, openFileMenu, closeFileMenu \} = useChatFileMenu\(\)/,
  );
  assert.match(shared, /onContextMenu=\{\(event\) => openFileMenu\(event, \{ path, quoteImage \}\)/);
  // An image attachment is the same chip as any other attachment now, so that
  // chip carries the file menu and the shared preview card hangs off it.
  assert.match(
    shared,
    /<ImageHoverCard src=\{dataUrl\} anchor=\{anchor\} onDismiss=\{dismiss\} \/>/,
  );
  assert.match(shared, /<ContextMenu state=\{fileMenu\} onClose=\{closeFileMenu\} \/>/);
  // A tool row's summary and a tool result's file and match lists name files
  // the same way, so they open the same item where the reference is rendered.
  assert.match(toolRow, /previewTarget\?\.kind === "file"/);
  assert.match(toolRow, /openFileMenu\(event, \{ path: previewTarget\.path \}\)/);
  assert.match(toolDetails, /openFileMenu\(event, \{ path: rel \}\)/);
  // Markdown owns one surface for its whole tree, because its blocks are
  // memoized and the references are spread across them.
  assert.match(markdown, /const fileMenuItems = useChatFileMenuItems\(\)/);
  assert.match(
    markdown,
    /<MarkdownFileMenuContext\.Provider value=\{openMarkdownFileMenu\}>/,
  );
  assert.match(markdown, /<ContextMenu state=\{fileMenu\} onClose=\{closeFileMenu\} \/>/);
  // Inline-code refs are links too: one menu follows the link destination,
  // never the label. Standalone images keep their own file menu.
  assert.match(markdown, /openFileMenu\(event, \{ path: ref, baseDir \}\)/);
  assert.match(markdown, /openFileMenu\(event, \{ path: localRef, baseDir, quoteImage: dataUrl && !offline/);
  assert.match(markdown, /onContextMenu=\{onLocalContextMenu\}/);
  // A local image that cannot be shown inline keeps a chip, and both carry the
  // menu only when local tools are allowed and the reference resolved to a file.
  assert.match(
    markdown,
    /const onLocalContextMenu =\s*localToolsAllowed && localRef && openFileMenu/,
  );
});

test("HTTP URLs keep their own menu instead of the file open submenu", () => {
  const menu = read("../src/hooks/use-chat-file-menu.tsx");
  // The submenu only recognizes HTML paths, and an HTTP link keeps its own
  // external/work-panel/copy menu.
  assert.match(menu, /isHtmlFilePath\(path\)/);
  assert.match(markdown, /if \(!web\) \{[\s\S]*?openFileMenu\(event,[\s\S]*?return;[\s\S]*?openContextMenu\(event,/);
});

test("the reference labels ship in the catalogs the menu reads", () => {
  const en = read("../../../packages/i18n/src/locales/en/index.ts");
  const zhCN = read("../../../packages/i18n/src/locales/zh-CN/index.ts");
  assert.match(en, /openWith: "Open with"/);
  assert.match(en, /openWithFileManager: "File Manager"/);
  assert.match(en, /openWithBuiltInBrowser: "Built-in browser"/);
  assert.match(en, /openWithDefaultBrowser: "Default browser"/);
  assert.match(en, /defaultBrowserOpenFailed:/);
  assert.match(en, /copyFullPath: "Copy full path"/);
  assert.match(en, /revealFileInFolder: "Show in folder"/);
  assert.match(zhCN, /revealFileInFolder: "在文件夹中打开"/);
  assert.match(en, /copyRelativePath: "Copy relative path"/);
  assert.match(zhCN, /openWith: "打开方式"/);
  assert.match(zhCN, /openWithFileManager: "文件管理器"/);
  assert.match(zhCN, /openWithBuiltInBrowser: "内置浏览器"/);
  assert.match(zhCN, /openWithDefaultBrowser: "默认浏览器"/);
  assert.match(zhCN, /defaultBrowserOpenFailed:/);
  assert.match(zhCN, /copyFullPath: "复制完整地址"/);
  assert.match(zhCN, /copyRelativePath: "复制相对地址"/);
});

test("remote workspace references retain copy actions but never offer local open or reveal actions", () => {
  const before = state.sessions;
  state.sessions = [{ id: state.activeSessionId, remoteWorkspace: { hostKey: "ssh", path: "/work/app" } }];
  let items;
  function Harness() { items = useChatFileMenuItems()({ path: "index.html" }); return null; }
  renderToStaticMarkup(React.createElement(Harness));
  assert.deepEqual(items.map(item => item.id), ["copy-full-path", "copy-relative-path"]);
  state.sessions = before;
});

test("a directory reference browses the file manager instead of the file view (issue #2113)", async () => {
  reset({
    root: "workspace",
    relativePath: "examples",
    absolutePath: "C:/project/examples",
    matchedBy: "exact-relative",
    target: "directory",
    projectRoot: { primary: true },
  });
  await openWithDestination("examples", undefined);
  assert.deepEqual(calls.tabs, [{
    id: "plugin:pi.file-manager/manager",
    kind: "plugin",
    resource: "pi.file-manager/manager",
    location: "examples",
  }]);
  assert.deepEqual(calls.files, []);
  assert.deepEqual(calls.toasts, []);

  // A directory in a sibling project folder still browses in the bundled file
  // manager and travels by its absolute path so the tree switches roots.
  reset({
    root: "workspace",
    relativePath: "docs",
    absolutePath: "C:/project-second/docs",
    matchedBy: "exact-relative",
    target: "directory",
    projectRoot: { primary: false },
  });
  await openWithDestination("docs", undefined);
  assert.deepEqual(calls.tabs.map((tab) => tab.location), ["C:/project-second/docs"]);
  assert.deepEqual(calls.files, []);
  assert.deepEqual(calls.openDirs, []);

  // The project root directory itself (`relativePath === ""`) and external
  // directories outside the project both open directly in the OS file manager.
  reset({
    root: "workspace",
    relativePath: "",
    absolutePath: "C:/project",
    matchedBy: "exact-absolute",
    target: "directory",
    projectRoot: { primary: true },
  });
  await openWithDestination("C:/project", undefined);
  assert.deepEqual(calls.openDirs, [["C:/project", "session-1"]]);
  assert.deepEqual(calls.tabs, []);
  assert.deepEqual(calls.files, []);
  assert.deepEqual(calls.toasts, []);

  reset({
    root: "external",
    relativePath: "同桌的你MV",
    absolutePath: "/Users/tal/Desktop/像素MV/同桌的你MV",
    matchedBy: "exact-absolute",
    target: "directory",
  });
  await openWithDestination("/Users/tal/Desktop/像素MV/同桌的你MV", undefined);
  assert.deepEqual(calls.openDirs, [["/Users/tal/Desktop/像素MV/同桌的你MV", "session-1"]]);
  assert.deepEqual(calls.tabs, []);
  assert.deepEqual(calls.files, []);
  assert.deepEqual(calls.toasts, []);

  // A scratch or non-project directory sits outside the bundled tree's project
  // roots, so a direct click opens it in the OS file manager instead.
  reset({
    root: "scratch",
    relativePath: "run",
    absolutePath: "C:/data/scratch/session-1/run",
    matchedBy: "exact-relative",
    target: "directory",
    sessionScratch: true,
  });
  await openWithDestination("run", undefined);
  assert.deepEqual(calls.openDirs, [["C:/data/scratch/session-1/run", "session-1"]]);
  assert.deepEqual(calls.tabs, []);
  assert.deepEqual(calls.files, []);
  assert.deepEqual(calls.toasts, []);

  // A refused OS open on a non-project directory reports a toast rather than
  // falling back to the file view.
  reset({
    root: "scratch",
    relativePath: "run",
    absolutePath: "C:/data/scratch/session-1/run",
    matchedBy: "exact-relative",
    target: "directory",
    sessionScratch: true,
  });
  revealFails = true;
  await openWithDestination("run", undefined);
  assert.deepEqual(calls.openDirs, []);
  assert.deepEqual(calls.tabs, []);
  assert.deepEqual(calls.toasts.map(([message]) => message), ["chat.fileRevealFailed:"]);
});

test("Show in folder and Copy full path resolve directory references", async () => {
  const dirMatch = {
    root: "scratch",
    relativePath: "额度图",
    absolutePath: "C:/data/scratch/session-1/额度图",
    matchedBy: "exact-absolute",
    target: "directory",
    sessionScratch: true,
  };
  reset(dirMatch);
  await revealRef(dirMatch.absolutePath);
  assert.deepEqual(calls.resolveOptions, [{ allowDirectory: true }]);
  assert.deepEqual(calls.revealDirs, [[dirMatch.absolutePath, "session-1"]]);
  assert.deepEqual(calls.reveals, []);
  assert.deepEqual(calls.toasts, []);

  reset(dirMatch);
  copied.length = 0;
  await copyRef(dirMatch.absolutePath, "absolute");
  assert.deepEqual(calls.resolveOptions, [{ allowDirectory: true }]);
  assert.deepEqual(copied, [dirMatch.absolutePath]);
  assert.deepEqual(calls.toasts.map(([message]) => message), ["chat.copied:"]);

  // Copying relative path on the project root itself yields "." instead of an error.
  reset({
    root: "workspace",
    relativePath: "",
    absolutePath: "C:/project",
    matchedBy: "exact-absolute",
    target: "directory",
    projectRoot: { primary: true },
  });
  copied.length = 0;
  await copyRef("C:/project", "relative");
  assert.deepEqual(copied, ["."]);
  assert.deepEqual(calls.toasts.map(([message]) => message), ["chat.copied:"]);
});

test("a directory reference without a loadable file manager reports and never opens the file view", async () => {
  const viewsBefore = state.pluginViews;
  state.pluginViews = [];
  try {
    reset({
      root: "workspace",
      relativePath: "examples",
      absolutePath: "C:/project/examples",
      matchedBy: "exact-relative",
      target: "directory",
      projectRoot: { primary: true },
    });
    await openWithDestination("examples", undefined);
    assert.deepEqual(calls.tabs, []);
    assert.deepEqual(calls.files, []);
    assert.deepEqual(calls.toasts.map(([message]) => message), ["chat.fileManagerUnavailable:"]);
  } finally {
    state.pluginViews = viewsBefore;
  }
});

test("incomplete lookup requires an explicit extension and cannot open the first hit", async () => {
  const match = projectMatch({ relativePath: "lib/report.pdf", absolutePath: "C:/project/lib/report.pdf", matchedBy: "path-suffix" });
  reset(() => calls.resolved.length === 1 ? { match: null, reason: "incomplete", candidates: [match] } : { match });
  await openWithDestination("report.pdf", "default-application");
  assert.deepEqual(calls.defaultBrowsers, []);
  assert.equal(state.chatFileChoice.canExtend, true);
  state.chatFileChoice.respond("extend");
  await flush();
  assert.equal(calls.resolveOptions[1].search, "extended");
  assert.deepEqual(calls.defaultBrowsers, [[match.absolutePath, undefined, state.activeSessionId]]);
});

test("a candidate cannot be substituted after a file disappears, changes root or the session changes", async () => {
  const picked = projectMatch({ relativePath: "docs/a.pdf", absolutePath: "C:/project/docs/a.pdf" });
  const other = projectMatch({ relativePath: "other/a.pdf", absolutePath: "C:/project/other/a.pdf" });
  for (const replacement of [null, { ...other, matchedBy: "exact-absolute" }, { ...picked, root: "external", matchedBy: "exact-absolute" }, "switch"]) {
    reset(ref => ref === "a.pdf" ? { match: null, reason: "ambiguous", candidates: [picked, other] } : { match: replacement });
    await openWithDestination("a.pdf", "default-application");
    const owner = state.activeSessionId;
    if (replacement === "switch") state.activeSessionId = "elsewhere";
    state.chatFileChoice.respond(0);
    await flush();
    state.activeSessionId = owner;
    assert.equal(state.chatFileChoice, undefined);
    assert.deepEqual(calls.defaultBrowsers, []);
    assert.equal(calls.resolved.length, replacement === "switch" ? 1 : 2);
  }
});

test("a stale link needs a deliberate selection and an exact recheck even for a single alternative", async () => {
  const file = projectMatch({ relativePath: "archive/clip 1.mp4", absolutePath: "C:/project/archive/clip 1.mp4", matchedBy: "basename" });
  const ref = "C:/project/old/clip 1.mp4";
  for (const outcome of ["cancel", "switched", "gone", "selected"]) {
    reset(path => path === ref ? { match: null, alternatives: [file] } : {
      match: outcome === "gone" ? null : { ...file, matchedBy: "exact-absolute" },
    });
    await openWithDestination(ref);
    assert.equal(calls.resolveOptions[0]?.suggestMoved, true);
    assert.deepEqual(state.chatFileChoice?.paths, [file.absolutePath]);
    assert.deepEqual(calls.tabs, []);
    const owner = state.activeSessionId;
    if (outcome === "switched") state.activeSessionId = "next-session";
    state.chatFileChoice.respond(outcome === "cancel" ? null : 0);
    await flush();
    state.activeSessionId = owner;
    assert.deepEqual(calls.tabs, []);
    assert.deepEqual(calls.files.map(args => args[0]), outcome === "selected" ? [file.relativePath] : []);
    assert.equal(calls.resolved.length, outcome === "selected" || outcome === "gone" ? 2 : 1);
    assert.deepEqual(calls.defaultBrowsers, []);
  }
});

test("missing project files can prepare a lookup draft but never overwrite pending input or trigger external actions", async () => {
  const ref = "exports/archive/file.csv";
  reset(() => ({ match: null, alternatives: [] }));
  await openWithDestination(ref);
  assert.equal(state.composerPrefill, undefined);
  assert.equal(state.chatFileChoice?.missing, true);
  state.composerPrefill = { text: "preserve this" };
  state.chatFileChoice.respond("draft");
  await flush();
  assert.equal(state.composerPrefill.text, "preserve this");
  delete state.composerPrefill;
  await openWithDestination("private/folder/report @team.csv");
  state.chatFileChoice.respond("draft");
  await flush();
  assert.deepEqual(state.composerPrefill, {
    sessionId: state.activeSessionId, text: "chat.fileSearchDraft:report _team.csv", fileReferences: [], appendMention: true,
  });
  delete state.composerPrefill;
  state.sessions = [{ id: state.activeSessionId, remoteWorkspace: { hostKey: "remote", path: "/app" } }];
  reset(null);
  await openWithDestination(ref);
  assert.equal(calls.resolveOptions[0]?.suggestMoved, undefined);
  assert.equal(state.chatFileChoice, undefined);
  state.sessions = [];
  for (const destination of ["default-application", "file-manager"]) {
    reset(null);
    await openWithDestination(ref, destination);
    assert.equal(calls.resolveOptions[0]?.suggestMoved, undefined);
    assert.equal(state.chatFileChoice, undefined);
    assert.deepEqual(calls.defaultBrowsers, []);
  }
});
