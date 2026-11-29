import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

const root = repositoryRoot();
const { build } = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");

const fixture = String.raw`
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { catalogs, flattenCatalog } from "@pi-desktop/i18n";
import { IPC } from "@pi-desktop/shared";
import { ComputerConsentDialog } from "../../apps/desktop/src/features/computer-use/ComputerConsentDialog";

await i18n.use(initReactI18next).init({
  lng: "en",
  keySeparator: false,
  resources: { en: { translation: flattenCatalog(catalogs.en) } },
  interpolation: { escapeValue: false },
});

const listeners = new Map();
let settings = { computerUse: { enabled: true } };
let capabilities = {
  platform: "darwin",
  backend: "macos-ax",
  fidelity: "full",
  accessibility: "not-requested",
  applicationAccessibility: "granted",
  capture: "not-requested",
};
let holdCapabilities = false;
const pendingCapabilities = [];
let capabilitiesError = null;
let backendRequestCount = 0;
const responses = [];

const nativeSetInterval = window.setInterval.bind(window);
const nativeClearInterval = window.clearInterval.bind(window);
window.setInterval = (cb, delay, ...args) => {
  if (delay === 1000) return -999;
  return nativeSetInterval(cb, delay, ...args);
};
window.clearInterval = (id) => {
  if (id === -999) return;
  nativeClearInterval(id);
};

window.piDesktop = {
  on(channel, handler) {
    listeners.set(channel, handler);
    return () => listeners.delete(channel);
  },
  async invoke(channel, payload) {
    if (channel === IPC.invoke.settingsGet) {
      return { ok: true, data: structuredClone(settings) };
    }
    if (channel === IPC.invoke.settingsSet) {
      settings = structuredClone(payload);
      return { ok: true, data: structuredClone(settings) };
    }
    if (channel === IPC.invoke.computerRequestBackendPermission) {
      backendRequestCount += 1;
      return { ok: true, data: { ...capabilities } };
    }
    if (channel === IPC.invoke.computerCapabilities) {
      if (holdCapabilities) {
        return new Promise((resolve) => pendingCapabilities.push(resolve));
      }
      if (capabilitiesError) {
        const err = capabilitiesError;
        capabilitiesError = null;
        return { ok: false, error: err };
      }
      return { ok: true, data: { ...capabilities } };
    }
    if (channel === IPC.invoke.computerConsentRespond) {
      responses.push(payload);
      return { ok: true, data: { ok: true } };
    }
    throw new Error("Unexpected IPC: " + channel);
  },
};

const rootNode = createRoot(document.getElementById("root"));
flushSync(() => rootNode.render(React.createElement(ComputerConsentDialog)));

const frame = () => new Promise(requestAnimationFrame);
function check(condition, message) {
  if (!condition) throw new Error(message);
}
async function until(predicate, message) {
  for (let i = 0; i < 120; i += 1) {
    if (predicate()) return;
    await frame();
  }
  throw new Error(message + " | DOM: " + document.documentElement.textContent);
}
const findButton = (re) =>
  [...document.querySelectorAll("button")].find((node) => re.test(node.textContent ?? ""));

window.computerConsentDialogProbe = async () => {
  const emitRequest = listeners.get(IPC.event.computerConsentRequest);
  check(typeof emitRequest === "function", "consent request listener missing");

  flushSync(() => {
    emitRequest({
      requestId: "req-1",
      reason: "os-permission",
      instruction: "Create calculation.txt on Desktop",
      capabilities: { ...capabilities },
    });
  });

  await until(() => !!findButton(/Open System Settings/), "initial action button missing");
  // Clicking the initial button requests backend permission and transitions to waiting state.
  flushSync(() => findButton(/Open System Settings/).click());
  await until(() => !!findButton(/I have granted it, continue/), "recheck button missing after waiting");
  check(backendRequestCount === 1, "expected one initial backend permission request");

  // Contradictory waiting message must not appear alongside backendGrantHint.
  const statusNodes = [...document.querySelectorAll('[role="status"]')];
  check(statusNodes.length === 1, "expected a single non-contradictory status message, got " + statusNodes.length);

  // Clicking "I have granted it, continue" while permission is still missing must show busy state
  // and then surface visible actionable feedback (never a silent no-op).
  holdCapabilities = true;
  flushSync(() => findButton(/I have granted it, continue/).click());
  await until(() => !!findButton(/Checking permission/), "busy rechecking label missing");
  check(findButton(/Checking permission/).disabled, "recheck button should disable while checking");
  check(pendingCapabilities.length === 1, "expected in-flight capabilities check");
  holdCapabilities = false;
  pendingCapabilities.shift()({ ok: true, data: { ...capabilities } });

  await until(
    () => document.documentElement.textContent.includes("local backend still lacks macOS Accessibility trust"),
    "still-missing backend permission did not show visible feedback",
  );
  check(responses.length === 0, "dialog must not approve while permission is still missing");

  // Reopen System Settings button is available in waiting state.
  const reopenBtn = findButton(/^Open System Settings$/);
  check(!!reopenBtn, "Open System Settings button missing in waiting state");
  flushSync(() => reopenBtn.click());
  await until(() => backendRequestCount === 2, "reopen button did not re-invoke permission request");

  // Capabilities check failure must surface an error rather than failing silently.
  capabilitiesError = { code: "HOST_UNAVAILABLE", message: "Host disconnected" };
  flushSync(() => findButton(/I have granted it, continue/).click());
  await until(
    () => document.documentElement.textContent.includes("HOST_UNAVAILABLE"),
    "recheck error was swallowed silently",
  );

  // Once backend Accessibility is granted, clicking "I have granted it, continue" approves and closes.
  capabilities = { ...capabilities, accessibility: "granted" };
  flushSync(() => findButton(/I have granted it, continue/).click());
  await until(() => responses.length === 1, "granted permission did not settle approval");
  check(responses[0].requestId === "req-1" && responses[0].decision === "approved", "wrong approval payload");
  await until(() => !document.querySelector('[role="dialog"]'), "dialog did not close after approval");

  return { passed: true, backendRequestCount };
};
`;

test("ComputerConsentDialog gives busy & error feedback on recheck, reopens Settings, and approves once granted", {
  skip: process.platform === "linux" && !process.env.DISPLAY ? "Electron requires a display" : false,
}, async () => {
  const temp = await mkdtemp(join(process.env.PI_SCRATCH_DIR ?? tmpdir(), "computer-consent-ui-"));
  try {
    await build({
      stdin: { contents: fixture, resolveDir: join(root, "scripts/e2e"), loader: "tsx" },
      outfile: join(temp, "renderer.js"),
      bundle: true,
      platform: "browser",
      format: "esm",
      jsx: "automatic",
      loader: { ".css": "empty" },
      define: { "process.env.NODE_ENV": '"production"' },
      alias: {
        "@pi-desktop/i18n": join(root, "packages/i18n/src"),
        "@pi-desktop/shared": join(root, "packages/shared/src"),
        react: join(root, "apps/desktop/node_modules/react"),
        "react-dom": join(root, "apps/desktop/node_modules/react-dom"),
        i18next: join(root, "apps/desktop/node_modules/i18next"),
        "react-i18next": join(root, "apps/desktop/node_modules/react-i18next"),
      },
      nodePaths: [join(root, "apps/desktop/node_modules")],
    });
    await writeFile(
      join(temp, "index.html"),
      '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="renderer.js"></script>',
    );
    await writeFile(
      join(temp, "main.cjs"),
      `
const { app, BrowserWindow } = require("electron");
const path = require("node:path");
app.setPath("userData", path.join(__dirname, "profile"));
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 640,
    height: 480,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  try {
    await win.loadFile(path.join(__dirname, "index.html"));
    console.log("COMPUTER_CONSENT_PROBE " + JSON.stringify(await win.webContents.executeJavaScript("window.computerConsentDialogProbe()")));
    app.exit(0);
  } catch (error) {
    console.error(error?.stack ?? error);
    app.exit(1);
  }
});`,
    );
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(resolveElectronBinary(root).electronBinary, [join(temp, "main.cjs")], {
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
    const timer = setTimeout(() => child.kill("SIGKILL"), 45_000);
    let code;
    try {
      code = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      });
    } finally {
      clearTimeout(timer);
    }
    assert.equal(code, 0, output.slice(-6000));
    const line = output.split(/\r?\n/).find((item) => item.startsWith("COMPUTER_CONSENT_PROBE "));
    assert.ok(line, output.slice(-6000));
    assert.deepEqual(JSON.parse(line.slice("COMPUTER_CONSENT_PROBE ".length)), {
      passed: true,
      backendRequestCount: 2,
    });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
