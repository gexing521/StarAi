import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

/**
 * End-to-end Electron verification for the bundled File Manager view:
 *
 * 1. Repeated host open requests for the same path keep the document open
 *    across same-root workspace-group enrichment, reload updated disk content
 *    when the open file is clean, restore the tree when the last document tab
 *    is closed, and reopen the latest disk content on a subsequent `view:open`.
 * 2. Empty-state and collapsed-sidebar project search remain reachable:
 *    launching empty with a previously persisted `treeCollapsed: true`
 *    automatically reveals the file list, manually collapsing the sidebar still
 *    presents a working project search input with clickable results alongside
 *    the search hint, and the header search button expands and focuses the
 *    sidebar search field.
 * 3. A `view:open` sent immediately after switching workspaces (before the
 *    fallback polling interval) opens the target file in the new workspace.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const viewEntry =
  process.env.PI_FILE_MANAGER_VIEW ??
  join(root, "apps/desktop/resources/plugins/pi.file-manager/views/index.html");
const electronBinary =
  process.env.PI_DESKTOP_ELECTRON_BIN ?? resolveElectronBinary(root).electronBinary;

const mainFixture = String.raw`
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const viewEntry = process.env.PI_FILE_MANAGER_VIEW;
app.setPath("userData", path.join(__dirname, "profile"));
app.on("window-all-closed", () => {});

const WAIT_MS = 15000;

async function waitForState(window, expression) {
  const deadline = Date.now() + WAIT_MS;
  let lastState = null;
  for (;;) {
    lastState = await readState(window);
    let met = false;
    try {
      met = await window.webContents.executeJavaScript("Boolean(" + expression + ")");
    } catch {
      met = false;
    }
    if (met) return { met: true, state: lastState };
    if (Date.now() > deadline) return { met: false, state: lastState };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function readState(window) {
  return window.webContents.executeJavaScript("(() => {" +
    "const aside = document.querySelector('aside');" +
    "const asideVisible = Boolean(aside && !aside.classList.contains('hidden'));" +
    "const cm = document.querySelector('.cm-content');" +
    "const inputs = [...document.querySelectorAll('input[aria-label]')].map((el) => ({" +
      "label: el.getAttribute('aria-label')," +
      "placeholder: el.getAttribute('placeholder')," +
      "visible: el.offsetParent !== null," +
      "value: el.value," +
      "focused: document.activeElement === el," +
    "}));" +
    "const options = [...document.querySelectorAll('[role=\"option\"]')].map((el) => el.getAttribute('title') || el.textContent);" +
    "return {" +
      "asideVisible," +
      "editorText: cm?.textContent ?? null," +
      "inputs," +
      "options," +
      "bodyText: (document.body?.textContent ?? '').slice(0, 400)," +
      "preloadError: window.__preloadError ? window.__preloadError() : null," +
    "};" +
  "})()");
}

async function openWindow(fixtures, { location = null, locale = "zh", initialCollapsed = false, workspaceMode = "primary-bare" }) {
  const window = new BrowserWindow({
    show: false,
    width: 1000,
    height: 700,
    webPreferences: {
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      preload: path.join(fixtures.dir, "preload.cjs"),
      additionalArguments: [
        "--fixture-ws-a=" + fixtures.workspaceA,
        "--fixture-ws-b=" + fixtures.workspaceB,
        "--fixture-locale=" + locale,
        "--fixture-collapsed=" + (initialCollapsed ? "1" : "0"),
        "--fixture-mode=" + workspaceMode,
      ],
    },
  });
  const viewUrl = pathToFileURL(viewEntry);
  if (location) viewUrl.searchParams.set("piViewOpen", location);
  await window.loadURL(viewUrl.href);
  return window;
}

app.whenReady().then(async () => {
  const fixtures = {
    dir: path.join(__dirname),
    workspaceA: process.env.PI_FIXTURE_WORKSPACE_A,
    workspaceB: process.env.PI_FIXTURE_WORKSPACE_B,
  };
  const report = {};
  try {
    const docRel = "trade_agent/requirements/新物流列表页需求分析.md";
    const docAbs = path.join(fixtures.workspaceA, docRel);

    // 1. Reopen & latest-file journey.
    const w1 = await openWindow(fixtures, {
      location: docRel,
      locale: "zh",
      workspaceMode: "primary-bare",
    });
    report.initialOpen = await waitForState(
      w1,
      "document.querySelector('.cm-content')?.textContent.includes('VERSION_ONE')",
    );

    // Enrich workspaceA with projectId + sibling root (same active primary root).
    await w1.webContents.executeJavaScript("window.__fixture.enrichWorkspaceA()");
    await new Promise((resolve) => setTimeout(resolve, 400));
    report.afterEnrich = await readState(w1);

    // Update file on disk and re-deliver the same path via view:open.
    await fs.writeFile(docAbs, "# 新物流列表页需求分析\nVERSION_TWO\n", "utf8");
    await w1.webContents.executeJavaScript(
      "window.__fixture.emit('view:open', { path: " + JSON.stringify(docRel) + " })",
    );
    report.afterReloadSamePath = await waitForState(
      w1,
      "document.querySelector('.cm-content')?.textContent.includes('VERSION_TWO')",
    );

    // Close the last document tab -> tree + search should automatically expand.
    await w1.webContents.executeJavaScript("document.querySelector('.fm-tab-close')?.click()");
    report.afterCloseLastTab = await waitForState(
      w1,
      "!document.querySelector('.fm-file-tab') && !document.querySelector('aside')?.classList.contains('hidden')",
    );

    // Update disk again and re-deliver the same path via view:open.
    await fs.writeFile(docAbs, "# 新物流列表页需求分析\nVERSION_THREE\n", "utf8");
    await w1.webContents.executeJavaScript(
      "window.__fixture.emit('view:open', { path: " + JSON.stringify(docRel) + " })",
    );
    report.afterReopenClosedTab = await waitForState(
      w1,
      "document.querySelector('.cm-content')?.textContent.includes('VERSION_THREE')",
    );
    w1.destroy();

    // 2. Empty state & collapsed sidebar search UX journey.
    const w2 = await openWindow(fixtures, {
      location: null,
      locale: "zh",
      initialCollapsed: true,
      workspaceMode: "primary-enriched",
    });
    // Starting empty with persisted treeCollapsed=true should reveal the sidebar.
    report.emptyStartupExpanded = await waitForState(
      w2,
      "!document.querySelector('aside')?.classList.contains('hidden')",
    );

    // Manually collapse the sidebar while no file is open.
    await w2.webContents.executeJavaScript(
      "document.querySelector('header button[aria-label=\"隐藏文件列表\"]')?.click()",
    );
    report.emptyCollapsedHasSearch = await waitForState(
      w2,
      "document.querySelector('aside')?.classList.contains('hidden') && " +
        "[...document.querySelectorAll('input[aria-label=\"搜索文件\"]')].some((el) => el.offsetParent !== null)",
    );

    // Type a Chinese keyword into the visible empty-state search input.
    await w2.webContents.executeJavaScript(
      "(() => {" +
        "const input = [...document.querySelectorAll('input[aria-label=\"搜索文件\"]')].find((el) => el.offsetParent !== null);" +
        "const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;" +
        "setter.call(input, '新物流');" +
        "input.dispatchEvent(new Event('input', { bubbles: true }));" +
      "})()",
    );
    report.emptySearchResults = await waitForState(
      w2,
      "[...document.querySelectorAll('[role=\"option\"]')].some((el) => (el.getAttribute('title') || '').includes('新物流列表页需求分析.md'))",
    );

    // Click the inline search result -> opens the file.
    await w2.webContents.executeJavaScript(
      "[...document.querySelectorAll('[role=\"option\"]')].find((el) => (el.getAttribute('title') || '').includes('新物流列表页需求分析.md'))?.click()",
    );
    report.openedFromEmptySearch = await waitForState(
      w2,
      "document.querySelector('.cm-content')?.textContent.includes('VERSION_THREE')",
    );

    // Click the header search button while sidebar is collapsed -> expands & focuses search input.
    await w2.webContents.executeJavaScript(
      "document.querySelector('header button[aria-label=\"搜索文件\"]')?.click()",
    );
    report.headerSearchExpanded = await waitForState(
      w2,
      "!document.querySelector('aside')?.classList.contains('hidden') && " +
        "document.activeElement === document.querySelector('aside input[aria-label=\"搜索文件\"]')",
    );
    w2.destroy();

    // 3. Immediate workspace switch + view:open before any 2s poll.
    const w3 = await openWindow(fixtures, {
      location: docRel,
      locale: "zh",
      workspaceMode: "primary-enriched",
    });
    await waitForState(
      w3,
      "document.querySelector('.cm-content')?.textContent.includes('VERSION_THREE')",
    );
    await w3.webContents.executeJavaScript("window.__fixture.switchToWorkspaceBOnly()");
    await w3.webContents.executeJavaScript(
      "window.__fixture.emit('view:open', { path: 'notes/target-b.md' })",
    );
    report.workspaceSwitchRace = await waitForState(
      w3,
      "document.querySelector('.cm-content')?.textContent.includes('WORKSPACE_B_LATEST')",
    );
    w3.destroy();

    // 4. External Markdown with embedded raster PNG data URI renders inline in preview,
    //    while SVG data URIs remain blocked as placeholders.
    const externalMdPath = path.join(path.dirname(fixtures.workspaceA), "downloads", "支持订单改址.md");
    const w4 = await openWindow(fixtures, {
      location: externalMdPath,
      locale: "zh",
      workspaceMode: "primary-enriched",
    });
    await waitForState(
      w4,
      "document.querySelector('.cm-content')?.textContent.includes('外置需求文档')",
    );
    await w4.webContents.executeJavaScript(
      "[...document.querySelectorAll('[role=\"tab\"]')].find((el) => el.textContent?.trim() === '预览')?.click()",
    );
    report.externalInlinePngPreview = await waitForState(
      w4,
      "(() => {" +
        "const imgs = [...document.querySelectorAll('.md-body img.md-image-preview')];" +
        "const png = imgs.find((img) => img.src.startsWith('data:image/png;base64,'));" +
        "const hasSvg = imgs.some((img) => img.src.includes('image/svg+xml'));" +
        "return Boolean(png && png.complete && png.naturalWidth === 1 && !hasSvg && document.querySelector('.md-body')?.textContent.includes('外置需求文档'));" +
      "})()",
    );
    w4.destroy();

    console.log("FILE_MANAGER_REOPEN_SEARCH_PROBE " + JSON.stringify({ ok: true, report }));
    app.exit(0);
  } catch (error) {
    console.error(
      "FILE_MANAGER_REOPEN_SEARCH_PROBE " +
        JSON.stringify({ ok: false, error: String(error?.stack ?? error), report }),
    );
    app.exit(1);
  }
});
`;

test(
  "File Manager reopens updated files on repeat view:open and keeps project search usable",
  {
    skip:
      process.platform === "linux" && !process.env.DISPLAY
        ? "Electron requires a display"
        : false,
  },
  async () => {
    const temp = await mkdtemp(join(tmpdir(), "pi-fm-reopen-search-"));
    try {
      const workspaceA = join(temp, "src");
      const siblingA = join(workspaceA, "sibling");
      const workspaceB = join(temp, "other-project");
      await mkdir(join(workspaceA, "trade_agent", "requirements"), { recursive: true });
      await mkdir(siblingA, { recursive: true });
      await writeFile(
        join(workspaceA, "trade_agent", "requirements", "新物流列表页需求分析.md"),
        "# 新物流列表页需求分析\nVERSION_ONE\n",
        "utf8",
      );
      await writeFile(join(siblingA, "extra.txt"), "sibling\n", "utf8");
      await mkdir(join(workspaceB, "notes"), { recursive: true });
      await writeFile(
        join(workspaceB, "notes", "target-b.md"),
        "# Target B\nWORKSPACE_B_LATEST\n",
        "utf8",
      );
      await mkdir(join(temp, "downloads"), { recursive: true });
      await writeFile(
        join(temp, "downloads", "支持订单改址.md"),
        [
          "# 外置需求文档",
          "",
          "![截图](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=)",
          "",
          "![拦截](data:image/svg+xml;base64,PHN2Zy8+)",
          "",
        ].join("\n"),
        "utf8",
      );

      await cp(
        join(root, "apps/desktop/resources/plugins/pi.file-manager"),
        join(temp, "staged", "pi.file-manager"),
        { recursive: true },
      );

      const preload = String.raw`
const { contextBridge } = require("electron");
const path = require("node:path");

const preloadError = (() => {
  try {
    const arg = (prefix) => process.argv.find((v) => v.startsWith(prefix))?.slice(prefix.length);
    const workspaceA = arg("--fixture-ws-a=");
    const workspaceB = arg("--fixture-ws-b=");
    const locale = arg("--fixture-locale=") || "zh";
    const initialCollapsed = arg("--fixture-collapsed=") === "1";
    const mode = arg("--fixture-mode=") || "primary-bare";
    const dataDir = path.join(workspaceA, "..", ".plugin-data");

    const wsABare = { path: workspaceA, name: "src" };
    const wsAEnriched = {
      path: workspaceA,
      name: "src",
      projectId: "proj-src",
      roots: [
        { path: workspaceA, name: "src", primary: true },
        { path: path.join(workspaceA, "sibling"), name: "sibling", primary: false },
      ],
    };
    const wsB = {
      path: workspaceB,
      name: "other-project",
      projectId: "proj-b",
      roots: [{ path: workspaceB, name: "other-project", primary: true }],
    };

    let activeWorkspace = mode === "primary-enriched" ? wsAEnriched : wsABare;
    let savedSettings = initialCollapsed
      ? { fmPrefs: { treeCollapsed: true } }
      : {};
    const listeners = new Map();

    const emit = (event, payload) => {
      for (const handler of listeners.get(event) ?? []) handler(payload);
    };

    const plugin = require(path.join(workspaceA, "..", "staged", "pi.file-manager", "main.js"));
    globalThis.pi = {
      workspace: { get: async () => activeWorkspace },
      plugin: {
        getDataPath: async () => dataDir,
        getSettings: async () => savedSettings,
        setSettings: async (next) => { savedSettings = { ...savedSettings, ...next }; },
      },
      fs: {},
    };

    contextBridge.exposeInMainWorld("pluginBridge", {
      async invoke(channel, payload = {}) {
        switch (channel) {
          case "app.getAppearance":
            return { base: "light", locale };
          case "workspace.get":
            return activeWorkspace;
          case "ui.showToast":
            return { ok: true };
          default:
            if (!channel.startsWith("fm.")) {
              throw new Error("Unexpected fixture channel: " + channel);
            }
            return await plugin.onPanelInvoke(channel, {
              ...payload,
              workspacePath: activeWorkspace.path,
            });
        }
      },
      on(event, handler) {
        let bucket = listeners.get(event);
        if (!bucket) {
          bucket = new Set();
          listeners.set(event, bucket);
        }
        bucket.add(handler);
        return () => bucket.delete(handler);
      },
    });
    contextBridge.exposeInMainWorld("__fixture", {
      emit,
      enrichWorkspaceA() {
        activeWorkspace = wsAEnriched;
        emit("workspace:changed", activeWorkspace);
      },
      switchToWorkspaceBOnly() {
        // Deliberately do NOT emit workspace:changed so view:open must fetch
        // the latest workspace itself before the 2s poll interval ticks.
        activeWorkspace = wsB;
      },
    });
    return null;
  } catch (error) {
    return String(error?.stack ?? error);
  }
})();
contextBridge.exposeInMainWorld("__preloadError", () => preloadError);
`;

      await writeFile(join(temp, "preload.cjs"), preload);
      await writeFile(join(temp, "main.cjs"), mainFixture);

      const env = {
        ...process.env,
        PI_FILE_MANAGER_VIEW: viewEntry,
        PI_FIXTURE_WORKSPACE_A: workspaceA,
        PI_FIXTURE_WORKSPACE_B: workspaceB,
      };
      delete env.ELECTRON_RUN_AS_NODE;

      const child = spawn(electronBinary, [join(temp, "main.cjs")], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding("utf8");
        stream.on("data", (chunk) => {
          output += chunk;
        });
      }
      const timeout = setTimeout(() => child.kill("SIGKILL"), 150_000);
      let code;
      try {
        code = await new Promise((resolve, reject) => {
          child.once("error", reject);
          child.once("close", resolve);
        });
      } finally {
        clearTimeout(timeout);
      }

      const line = output
        .split(/\r?\n/)
        .find((item) => item.startsWith("FILE_MANAGER_REOPEN_SEARCH_PROBE "));
      assert.ok(line, output.slice(-8000));
      assert.equal(code, 0, output.slice(-8000));
      const result = JSON.parse(
        line.slice("FILE_MANAGER_REOPEN_SEARCH_PROBE ".length),
      );
      assert.equal(result.ok, true, output.slice(-8000));

      const r = result.report;
      assert.equal(r.initialOpen.met, true, JSON.stringify(r.initialOpen));
      assert.match(
        r.afterEnrich.editorText ?? "",
        /VERSION_ONE/,
        "enriching multi-root workspace metadata must not wipe the open document",
      );
      assert.equal(r.afterReloadSamePath.met, true, JSON.stringify(r.afterReloadSamePath));
      assert.equal(r.afterCloseLastTab.met, true, JSON.stringify(r.afterCloseLastTab));
      assert.equal(r.afterReopenClosedTab.met, true, JSON.stringify(r.afterReopenClosedTab));
      assert.equal(r.emptyStartupExpanded.met, true, JSON.stringify(r.emptyStartupExpanded));
      assert.equal(r.emptyCollapsedHasSearch.met, true, JSON.stringify(r.emptyCollapsedHasSearch));
      assert.match(r.emptyCollapsedHasSearch.state.bodyText, /输入关键词以搜索整个项目/);
      assert.equal(r.emptySearchResults.met, true, JSON.stringify(r.emptySearchResults));
      assert.equal(r.openedFromEmptySearch.met, true, JSON.stringify(r.openedFromEmptySearch));
      assert.equal(r.headerSearchExpanded.met, true, JSON.stringify(r.headerSearchExpanded));
      assert.equal(r.workspaceSwitchRace.met, true, JSON.stringify(r.workspaceSwitchRace));
      assert.equal(r.externalInlinePngPreview.met, true, JSON.stringify(r.externalInlinePngPreview));
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  },
);
