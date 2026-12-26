import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { mediaSamples } from "./helpers/preview-media-samples.mjs";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

test("the isolated bundled File Manager can play and seek large local files", {
  skip: process.platform === "linux" && !process.env.DISPLAY ? "Electron requires a display" : false,
}, async t => {
  const root = repositoryRoot();
  const desktop = join(root, "apps/desktop");
  const esbuild = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");
  const dir = await mkdtemp(join(process.env.PI_SCRATCH_DIR || tmpdir(), "file-manager-media-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "project"));
  await mediaSamples(dir, desktop);
  await symlink(join(desktop, "node_modules"), join(dir, "node_modules"), "junction");
  await esbuild.build({ entryPoints: [join(desktop, "electron/preload/plugin-panel.ts")], outfile: join(dir, "panel.cjs"),
    bundle: true, platform: "node", format: "cjs", external: ["electron"] });
  await esbuild.build({ entryPoints: [join(desktop, "test/helpers/file-manager-preview-main.mjs")], outfile: join(dir, "main.mjs"),
    bundle: true, platform: "node", format: "esm", packages: "external" });
  const env = { ...process.env, PI_FILE_MANAGER_FIXTURE: join(desktop, "resources/plugins/pi.file-manager") };
  delete env.ELECTRON_RUN_AS_NODE;
  const { stdout } = await promisify(execFile)(resolveElectronBinary(root).electronBinary, [join(dir, "main.mjs")],
    { env, timeout: 45000, killSignal: "SIGKILL" }).catch(error => {
      throw Error([error.message, error.stdout, error.stderr].join("\n").slice(-4000));
    });
  assert.match(stdout, /FILE_MANAGER_STREAM_OK/);
});
