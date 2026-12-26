import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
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
import "./styles/tokens.css";
import "./styles/ui-kit.css";
import "./styles/employees.css";
import "./styles/group-chat.css";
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
  if (fail && input.id === "chenmo-engineer") throw Error("storage unavailable");
  records.set(input.id, input);
  if (input.id === "chenmo-engineer") throw Error("concurrent create");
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
  check(document.querySelector(".employees-title")?.textContent === "群星 · 专家库", "expert directory title");
  check(!all(".starter-team-card").length, "templates in employee directory");
  const openGroup = async () => {
    const trigger = document.querySelector('.employees-header [aria-haspopup="dialog"]');
    check(trigger?.textContent.trim() === "天枢 · 指挥台", "command action");
    trigger.click();
    await paint();
    check(document.querySelector("dialog[open] #group-create-title")?.textContent === "天枢 · 指挥台", "command dialog title");
    if (document.querySelector('dialog[data-view="goal"]')) {
      all("dialog .settings-segment button").find(b => b.textContent === "团队模板").click();
      await paint();
    }
  };
  await openGroup();
  check(all("dialog[open] .starter-team-card").length === 4, "missing group templates");
  const body = document.querySelector("dialog .group-create-body");
  check(body.scrollWidth <= body.clientWidth && body.clientHeight > 0, "template viewport");
  const teams = STARTER_EMPLOYEE_TEAMS;
  const card = team => all(".starter-team-card").find(el => el.textContent.includes(team.name));
  const start = async team => { card(team).querySelector("button").click(); await paint(); };
  await portraits(".starter-team-card", 14);
  const grid = document.querySelector(".starter-teams-grid");
  for (const [width, expected] of [[1024, "2,2"], [800, "2,2"], [320, "1,1,1,1"]]) {
    grid.style.width = width + "px";
    await paint();
    const rows = new Map();
    for (const team of teams) {
      const el = card(team);
      const y = el.getBoundingClientRect().top;
      rows.set(y, (rows.get(y) ?? 0) + 1);
      check(el.scrollWidth <= el.clientWidth, "overflow: " + team.name);
      const people = [...el.querySelectorAll(".starter-team-member")];
      check(people.map(p => p.dataset.employeeId).join() === team.memberPresetIds.join(), "displayed order");
      check(new Set(people.map(p => p.dataset.employeeId)).size === people.length, "duplicate on card");
      check(people.every(p => p.querySelector(".starter-team-member-role").textContent), "missing role");
      check(el.querySelector(".starter-team-meta").textContent.includes(people.length + " 人"), "member count");
    }
    check([...rows.values()].join() === expected, "layout at " + width);
  }
  grid.style.removeProperty("width");
  await start(teams[0]);
  check(groups.length === 0 && notices.includes("storage unavailable"), "partial group created");
  check(document.querySelector("dialog[open] [role=alert]"), "no retry after failed creation");
  fail = false;
  const first = records.get(teams[0].leaderPresetId);
  records.set(first.id, { ...first, body: "personal", avatarImage: "missing.png" });
  for (const [i, team] of teams.entries()) {
    if (i === 0) {
      useAppStore.setState({ openProjectPaths: ["/chosen"] });
      await paint();
      const project = document.querySelector("dialog .group-create-project select");
      project.value = "/chosen";
      project.dispatchEvent(new Event("change", { bubbles: true }));
      await paint();
    }
    await start(team);
    check(!document.querySelector("dialog[open]"), "template did not close on success");
    const config = groups[i]?.groupConfig;
    check(groups[i].projectPath === (i === 0 ? "/chosen" : undefined), "template uses only this dialog's project");
    check(groups[i]?.title === team.name && config.mode === team.mode && config.leaderId === team.leaderPresetId &&
      config.memberIds.join() === team.memberPresetIds.join() && config.maxTurns >= config.memberIds.length, "incomplete roster");
    if (team.mode === "handoff") check(config.continuousHandoff === true, "starter handoff was capped");
    check(!config.memberIds.includes("chenmo-engineer") === (team.id === "decision-council"), "developer scope");
    check(records.size === new Set(teams.slice(0, i + 1).flatMap(t => t.memberPresetIds)).size, "shared members");
    await openGroup();
  }
  const installAll = () => all("button").find(b => b.textContent.includes(i18n.t("employees.starterTeams.installAll")));
  installAll().click();
  await paint();
  check(records.size === 12 && records.get(first.id).body === "personal", "starter merge");
  await portraits(".employee-card", 12);
  check(!installAll(), "install action still visible");
  const cancel = async () => {
    all("dialog button").find(b => b.textContent === "取消").click();
    await paint();
  };
  await cancel();
  const filter = async name => {
    all(".emp-filter-pill").find(b => b.textContent.startsWith(name)).click();
    await paint();
    return all(".employee-card").map(el => el.dataset.employeeId).sort();
  };
  check((await filter("写作")).join() === "wenxi-copywriter,xiazhi-writer", "unrelated creative roles in writing");
  check((await filter("导演")).join() === "shenyan-director", "direction filter");
  check((await filter("影音制作")).length === 3, "production filter");
  check((await filter("设计")).join() === "linche-designer", "design filter");
  await filter("全部");
  const twin = { ...records.get("wenxi-copywriter"), id: "copy-twin", displayName: "另一位文案" };
  records.set(twin.id, twin);
  await useEmployeesStore.getState().refreshEmployees();
  await paint();
  check(all(".employee-card").length === 12, "similar role not folded");
  document.querySelector(".employees-similar").click();
  await paint();
  check(all(".employee-card").length === 13, "similar profile not reachable");
  records.delete(twin.id);
  await useEmployeesStore.getState().refreshEmployees();
  await paint();
  const pick = all(".employee-card-select")[0];
  pick.click();
  await paint();
  await openGroup();
  check(all("dialog .group-create-roster :checked").length === 1, "lost preselected employee");
  await cancel();
  pick.click();
  await paint();
  const model = "gpt-6.3-astra", group = "gpt顶级渠道[推荐]";
  const neon = "gemini-4-neon", neonGroup = "Gemini稳定分组-高缓";
  useAppStore.setState({ providers: [{ id: "starai-managed-fixture", enabled: true,
    models: [{ id: model }], starAiGroup: { id: group, chatModels: [model] } },
    { id: "starai-managed-neon", enabled: true, models: [{ id: neon }], starAiGroup: { id: neonGroup, chatModels: [neon] } },
    { id: "starai-managed-discount", enabled: true, models: [{ id: "minimax-m4" }],
      starAiGroup: { id: "minimax特价", chatModels: ["minimax-m4"] } }] });
  await paint();
  const chips = () => all(".employee-card .emp-meta-chip").filter(el => el.title === group && el.textContent === model);
  check(chips().length === 12, "all employee models use the GPT top route");
  check(!all(".employee-card .emp-meta-chip").some(el => el.textContent === "minimax-m4"), "stale starter model");
  useAppStore.setState({ providers: [] });
  await paint();
  check(!chips().length, "stale group after revocation");
  check([...records.values()].every(r => r.permissionPreset === "auto" && r.tools.includes("Bash")), "starter tools");
  all("button").find(b => b.textContent.includes(i18n.t("employees.actions.newEmployee"))).click();
  await paint();
  all(".emp-tab-btn").find(b => b.textContent.includes("模型与权限")).click();
  await paint();
  check(document.querySelector(".emp-perm-card.is-active")?.textContent.includes("全自动执行"), "new employee default tools");
  const effort = all(".emp-select").find(field => field.querySelector('option[value="max"]'));
  check(effort?.value === "max" && effort.selectedOptions[0].textContent === "最高（Max）", "new employee maximum thinking");
  effort.value = "xhigh";
  effort.dispatchEvent(new Event("change", { bubbles: true }));
  await paint();
  check(effort.value === "xhigh", "manual effort selection");
  all(".emp-perm-card")[0].click();
  await paint();
  check(all(".emp-perm-card")[0].classList.contains("is-active"), "manual downgrade");
  const store = useEmployeesStore.getState();
  await store.createEmployee({ id: "bare-employee", name: "bare-employee", body: "x" });
  const bare = records.get("bare-employee");
  check(bare?.permissionPreset === "auto" && bare.tools.includes("Bash") && bare.tools.includes("Write"), "create default tools");
  check(bare.thinkingLevel === "max", "create default effort");
  await store.createEmployee({ id: "custom-employee", name: "custom-employee", body: "x", tools: ["Read"], thinkingLevel: "low" });
  check(records.get("custom-employee")?.thinkingLevel === "low", "custom effort kept");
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
    await writeFile(join(dir, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><div id="root"></div><script type="module" src="renderer.js"></script>');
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
    await symlink(join(desktop, "node_modules"), join(dir, "node_modules"), "junction");
    await build({ stdin: { contents: main, resolveDir: join(desktop, "electron/main") },
      outfile, bundle: true, platform: "node", format: "esm", packages: "external" });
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
