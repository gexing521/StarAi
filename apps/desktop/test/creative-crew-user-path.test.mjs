import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

const root = repositoryRoot();
const desktop = join(root, "apps/desktop");
const { build } = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");
const fixture = `
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { catalogs, flattenCatalog } from "@pi-desktop/i18n";
import { STARTER_EMPLOYEE_TEAMS } from "@pi-desktop/shared";
import { useAppStore } from "./stores/app-store";
import { useEmployeesStore } from "./stores/employees-store";
import { api } from "./lib/api";
import { employeesApi } from "./lib/employees-api";
import { EmployeesPage } from "./pages/EmployeesPage";
await i18n.use(initReactI18next).init({ lng: "zh-CN", keySeparator: false,
  resources: { "zh-CN": { translation: flattenCatalog(catalogs["zh-CN"]) } } });
const records = new Map(), groups = [], notices = [];
let fail = true;
api.onPluginChanged = employeesApi.onGroupStateChanged = () => () => {};
api.listUserSubagents = async () => ({ subagents: [...records.values()] });
api.createUserSubagent = async input => {
  if (records.has(input.id)) throw Error("duplicate");
  if (fail && input.id === "luzhou-editor") throw Error("storage unavailable");
  records.set(input.id, input);
  if (input.id === "luzhou-editor") throw Error("concurrent create");
  return { subagent: input };
};
api.createSession = async session => { groups.push(session); return { session: { id: "group" } }; };
useAppStore.setState({ refreshSessions: async () => {}, selectSession: async () => {},
  showToast: text => notices.push(text) });
const all = selector => [...document.querySelectorAll(selector)];
const paint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
function check(ok, label) { if (!ok) throw Error(label + ": " + notices.join()); }
async function portraits(selector, count) {
  const imgs = all(selector + " img.emp-avatar-img");
  check(imgs.length === count, "image count " + imgs.length);
  await Promise.all(imgs.map(img => img.decode()));
  check(imgs.every(img => img.naturalWidth === 256 && img.naturalHeight === 256), "portrait size");
}
window.probe = async () => {
  const app = createRoot(document.querySelector("#root"));
  flushSync(() => app.render(<EmployeesPage />));
  await paint();
  const teams = STARTER_EMPLOYEE_TEAMS.filter(t => t.id.endsWith("-crew"));
  const card = team => all(".starter-team-card").find(el => el.textContent.includes(team.name));
  const start = async team => { card(team).querySelector("button").click(); await paint(); };
  await portraits(".starter-team-card", STARTER_EMPLOYEE_TEAMS.reduce((n,t) => n + Math.min(t.memberPresetIds.length,4), 0));
  await start(teams[0]);
  check(groups.length === 0 && notices.includes("storage unavailable"), "partial group created");
  fail = false;
  const first = records.get(teams[0].leaderPresetId);
  records.set(first.id, { ...first, body: "personal", avatarImage: "missing.png" });
  for (const [i, team] of teams.entries()) {
    await start(team);
    const config = groups[i]?.groupConfig;
    check(groups[i]?.title === team.name && config.mode === "handoff" && config.leaderId === team.leaderPresetId &&
      config.memberIds.join() === team.memberPresetIds.join() && config.maxTurns >= 7, "incomplete handoff");
    check(records.size === (i ? 10 : 7), "shared members");
  }
  all("button").find(b => b.textContent.includes("一键安装全部预设员工")).click();
  await paint();
  check(records.size === 16 && records.get(first.id).body === "personal", "starter merge");
  await portraits(".employee-card", 16);
  check(!all("button").some(b => b.textContent.includes("一键安装全部预设员工")), "install action still visible");
  const model = "gpt-6.3-astra", group = "gpt顶级渠道[推荐]";
  useAppStore.setState({ providers: [{ id: "starai-managed-fixture", enabled: true,
    models: [{ id: model }], starAiGroup: { id: group, chatModels: [model] } }] });
  await paint();
  const chips = () => all(".employee-card .emp-meta-chip").filter(el => el.title === group && el.textContent === model);
  check(chips().length === 5, "role models on employee cards");
  useAppStore.setState({ providers: [] });
  await paint();
  check(!chips().length, "stale group after revocation");
  check([...records.values()].every(r => r.permissionPreset === "auto" && r.tools.includes("Bash")), "starter tools");
  all("button").find(b => b.textContent.includes("新建员工")).click();
  await paint();
  all(".emp-tab-btn").find(b => b.textContent.includes("模型与权限")).click();
  await paint();
  check(document.querySelector(".emp-perm-card.is-active")?.textContent.includes("全自动执行"), "new employee default tools");
  all(".emp-perm-card")[0].click();
  await paint();
  check(all(".emp-perm-card")[0].classList.contains("is-active"), "manual downgrade");
  const store = useEmployeesStore.getState();
  await store.createEmployee({ id: "bare-employee", name: "bare-employee", body: "x" });
  const bare = records.get("bare-employee");
  check(bare?.permissionPreset === "auto" && bare.tools.includes("Bash") && bare.tools.includes("Write"), "create default tools");
  await store.createEmployee({ id: "custom-employee", name: "custom-employee", body: "x", tools: ["Read"] });
  check(records.get("custom-employee")?.tools.join() === "Read", "custom tools kept");
  app.unmount();
  return "passed";
};`;

test("clean employee gallery, failed installation, shared crews and offline portrait protocol", {
  skip: process.platform === "linux" && !process.env.DISPLAY ? "Electron requires a display" : false,
}, async () => {
  const dir = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "crew-"));
  try {
    await cp(join(desktop, "resources/employee-portraits"), join(dir, "resources/employee-portraits"), { recursive: true });
    await build({ stdin: { contents: fixture, resolveDir: join(desktop, "src"), loader: "tsx" },
      outfile: join(dir, "renderer.js"), bundle: true, platform: "browser", format: "esm", jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' }, nodePaths: [join(desktop, "node_modules")] });
    await writeFile(join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="renderer.js"></script>');
    const main = `
import { app, BrowserWindow, protocol } from "electron";
import { installGeneratedMediaProtocol, GENERATED_MEDIA_SCHEME_PRIVILEGES } from "./star-ai-media-protocol";
protocol.registerSchemesAsPrivileged([GENERATED_MEDIA_SCHEME_PRIVILEGES]);
app.setPath("userData", ${JSON.stringify(join(dir, "profile"))});
app.whenReady().then(async () => {
installGeneratedMediaProtocol(${JSON.stringify(dir)});
const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, backgroundThrottling: false } });
win.webContents.on("console-message", e => console.error(e.message));
  await win.loadFile(${JSON.stringify(join(dir, "index.html"))});
  console.log("CREW " + await win.webContents.executeJavaScript("window.probe()"));
  app.exit(0);
}).catch(e => { console.error(e.stack || e); app.exit(1); });`;
    const outfile = join(dir, "out/main/index.mjs");
    await build({ stdin: { contents: main, resolveDir: join(desktop, "electron/main") },
      outfile, bundle: true, platform: "node", format: "esm", external: ["electron"] });
    const env = { ...process.env, HOME: dir, USERPROFILE: dir };
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout } = await promisify(execFile)(resolveElectronBinary(root).electronBinary, [outfile], {
      env, timeout: 60_000, killSignal: "SIGKILL",
    });
    assert.match(stdout, /CREW passed/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
