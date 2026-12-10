import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

// Execute the real entry, check, cache and localized dialog adapter. Stub the OS,
// relay, storage maintenance and business composition root at the boot boundary.
const moduleURL = (src) => `data:text/javascript,${encodeURIComponent(src)}`;
test("packaged boot cannot reach the composition root via download, activation or second launch", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "starai-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let version = "0.0.9", boots = 0, quits = 0, checks = 0;
  const dialogs = [], pages = [];
  const app = Object.assign(new EventEmitter(), { isPackaged: true, getLocale: () => "zh-CN", getName: () => "StarAI",
    getPath: () => dir, getVersion: () => version, whenReady: async () => {}, quit: () => { quits++; } });
  const fixture = { app, BrowserWindow: { getAllWindows: () => [] }, dialog: { async showMessageBox(box) {
    dialogs.push(box);
    app.emit("activate"); app.emit("second-instance");
    return { response: dialogs.length === 1 ? 0 : box.cancelId };
  } }, shell: { async openExternal(url) { pages.push(url); } }, boot: () => { boots++; } };
  globalThis.starAiGateFixture = fixture;
  t.after(() => { delete globalThis.starAiGateFixture; });
  t.mock.method(globalThis, "fetch", async () => {
    if (++checks !== 1) throw Error("fixture network offline");
    return Response.json({ success: true, data: { minimum_version: "0.0.10", update_required: true } });
  });
  t.mock.method(console, "warn", () => {});
  const stubs = {
    electron: "export const {app,BrowserWindow,dialog,shell} = globalThis.starAiGateFixture;",
    "./storage/bootstrap": "export async function prepareStorage() {}",
    "./installation": "export const defaultDataDir = '', hasSingleInstanceLock = true, singleInstanceRequired = true;",
    "./plugin-schemes": "export function registerPluginSchemes() {}",
    "./index": "globalThis.starAiGateFixture.boot();",
  };
  const hooks = registerHooks({ resolve(id, context, next) {
    if (Object.hasOwn(stubs, id)) return { url: moduleURL(stubs[id]), shortCircuit: true };
    if (id === "./star-ai-version-policy" || id === "./star-ai-upgrade-dialog") return next(`${id}.ts`, context);
    return next(id, context);
  } });
  t.after(() => hooks.deregister());
  const start = async (launch) => {
    await import(`../electron/main/entry.ts?launch=${launch}`);
    await setImmediate();
  };
  await start(1);
  assert.equal(boots, 0);
  assert.equal(quits, 1);
  assert.deepEqual(pages, ["https://starlinkaisite.com/download"]);
  assert.equal(dialogs.length, 2);
  assert.match(dialogs[0].message, /0\.0\.9/);
  assert.match(dialogs[0].message, /0\.0\.10/);
  await start(2); // same obsolete binary, fresh process state, cached floor only
  assert.equal(boots, 0);
  assert.equal(quits, 2);
  version = "0.0.10";
  await start(3);
  assert.equal(boots, 1);
  assert.equal(quits, 2);
});
