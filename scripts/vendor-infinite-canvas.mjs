// Rebuild the pinned local CLI. No Git, pnpm or separate Node installation at runtime.
// Usage: node scripts/vendor-infinite-canvas.mjs [local-upstream-checkout]
import { execFileSync } from "node:child_process";
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createPackage } from "@electron/asar";
import { embedCli } from "./infinite-canvas/embed-cli.mjs";
import { installCancellation } from "./infinite-canvas/cancel.mjs";
import { integrateDesktopModels } from "./infinite-canvas/integrate.mjs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const upstream = "https://github.com/basketikun/infinite-canvas.git";
const revision = "f14f2fc180f1473443b369fa548705c195a41911"; // v1.1.0
const resources = resolve(import.meta.dirname, "../apps/desktop/resources");
const cwd = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "vendor-canvas-"));
const run = (command, ...args) => execFileSync(command, args, { cwd, stdio: "inherit" });
const cli = join(cwd, "apps/cli");
const stage = join(cwd, "desktop-cli");

async function notices(inputs) {
  const packages = new Set();
  const text = [];
  for (const file of Object.keys(inputs)) {
    if (!file.includes("node_modules/")) continue;
    let dir = dirname(resolve(cli, file));
    while (dir.includes("node_modules") && !packages.has(dir)) {
      const names = await readdir(dir);
      const license = names.find(name => /^(license|licence|copying)(\.md|\.txt)?$/i.test(name));
      if (license) {
        packages.add(dir);
        text.push(`${dir.split("node_modules/").pop()}\n\n${await readFile(join(dir, license), "utf8")}`);
        break;
      }
      dir = dirname(dir);
    }
  }
  await writeFile(join(stage, "THIRD-PARTY-NOTICES.txt"), text.sort().join("\n\n"));
}

try {
  run("git", "init", "--quiet");
  run("git", "fetch", "--depth=1", process.argv[2] ? resolve(process.argv[2]) : upstream, revision);
  run("git", "checkout", "--quiet", "--detach", revision);
  const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  run(pnpm, "install", "--frozen-lockfile", "--ignore-scripts", "--filter", "@basketikun/infinite-canvas...");
  await integrateDesktopModels(cwd);
  await embedCli(cwd);
  await installCancellation(cwd);
  const env = { ...process.env, VITE_BASE: "/", VITE_ANALYTICS_GA4_ID: "", VITE_ANALYTICS_BAIDU_ID: "" };
  execFileSync(pnpm, ["run", "build:cli"], { cwd, stdio: "inherit", env });
  await cp(join(cli, "dist/ui"), join(stage, "dist/ui"), { recursive: true });
  await copyFile(join(cli, "agent-instructions.md"), join(stage, "agent-instructions.md"));
  await copyFile(join(cli, "package.json"), join(stage, "package.json"));
  // Bundle the official CLI's external JS dependencies from its frozen tree.
  // Only the upstream N-API lock binding is loaded outside the archive.
  const { build } = createRequire(join(cli, "package.json"))("esbuild");
  const result = await build({
    absWorkingDir: cli, entryPoints: ["dist/index.js"], outfile: join(stage, "dist/index.mjs"),
    platform: "node", target: "node22", format: "esm", bundle: true, metafile: true,
    banner: { js: 'import { createRequire as desktopRequire } from "node:module"; const require = desktopRequire(import.meta.url);' },
    define: { "process.env.WS_NO_BUFFER_UTIL": "true", "process.env.WS_NO_UTF_8_VALIDATE": "true" },
    plugins: [{ name: "native-lock", setup(builder) {
      builder.onLoad({ filter: /fs-native-extensions[/\\]binding\.js$/ }, () => ({
        contents: 'const binding = "../../canvas-lock/" + process.platform + "-" + process.arch + ".node"; module.exports = require(binding);',
      }));
    } }],
  });
  await notices(result.metafile.inputs);
  const archive = join(cwd, "infinite-canvas.asar");
  await createPackage(stage, archive);
  await mkdir(join(resources, "canvas-lock"), { recursive: true });
  for (const os of ["darwin", "win32", "linux"]) for (const arch of ["arm64", "x64"]) {
    const target = `${os}-${arch}`;
    await copyFile(join(cli, "node_modules/fs-native-extensions/prebuilds", target, "fs-native-extensions.node"),
      join(resources, "canvas-lock", `${target}.node`));
  }
  await copyFile(archive, join(resources, "infinite-canvas.asar"));
  await copyFile(join(cwd, "LICENSE"), join(resources, "licenses/infinite-canvas-MIT.txt"));
} finally {
  await rm(cwd, { recursive: true, force: true });
}
