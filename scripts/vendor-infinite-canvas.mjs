// Rebuild the checked-in web distribution. No dependency install or Git access at app startup.
// Usage: node scripts/vendor-infinite-canvas.mjs [local-upstream-checkout]
import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { createPackage } from "@electron/asar";
import { integrateDesktopModels } from "./infinite-canvas/integrate.mjs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const upstream = "https://github.com/basketikun/infinite-canvas.git";
const revision = "f14f2fc180f1473443b369fa548705c195a41911"; // v1.1.0
const desktop = resolve(import.meta.dirname, "../apps/desktop");
const cwd = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "vendor-canvas-"));
const run = (command, ...args) => execFileSync(command, args, { cwd, stdio: "inherit" });
try {
  run("git", "init", "--quiet");
  run("git", "fetch", "--depth=1", process.argv[2] ? resolve(process.argv[2]) : upstream, revision);
  run("git", "checkout", "--quiet", "--detach", revision);
  const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  run(pnpm, "install", "--frozen-lockfile", "--ignore-scripts", "--filter", "@infinite-canvas/web...");
  await integrateDesktopModels(cwd);
  const env = { ...process.env, VITE_BASE: "/", VITE_ANALYTICS_GA4_ID: "", VITE_ANALYTICS_BAIDU_ID: "" };
  execFileSync(pnpm, ["run", "build:web"], { cwd, stdio: "inherit", env });
  const site = join(cwd, "apps/web/dist");
  const html = await readFile(join(site, "index.html"), "utf8");
  if (!html.includes('src="/assets/index-')) throw new Error("Unexpected workbench entry point");
  const archive = join(cwd, "infinite-canvas.asar");
  await createPackage(site, archive);
  await copyFile(archive, join(desktop, "resources/infinite-canvas.asar"));
  await copyFile(join(cwd, "LICENSE"), join(desktop, "resources/licenses/infinite-canvas-MIT.txt"));
} finally {
  await rm(cwd, { recursive: true, force: true });
}
