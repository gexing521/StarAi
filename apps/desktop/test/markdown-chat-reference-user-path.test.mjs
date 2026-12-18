import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { repositoryRoot, resolveElectronBinary } from "../../../scripts/e2e/boot.mjs";

test("Chromium file click, reveal and missing link keep the Markdown destination", {
  skip: process.platform === "linux" && !process.env.DISPLAY ? "Electron requires a display" : false,
  timeout: 90_000,
}, async () => {
  const root = repositoryRoot();
  const { appDir, electronBinary } = resolveElectronBinary(root);
  const { build } = createRequire(join(root, "packages/agent-runtime/package.json"))("esbuild");
  const dir = await mkdtemp(join(process.env.PI_SCRATCH_DIR ?? tmpdir(), "chat-destination-"));
  try {
    await mkdir(join(dir, "docs"));
    for (const prefix of ["client", "vendor"]) {
      await mkdir(join(dir, prefix, "docs/plans"), { recursive: true });
      await mkdir(join(dir, prefix, "cases"));
      await writeFile(join(dir, prefix, "docs/plans/design.html"), "<!doctype html><title>Review</title>");
      await writeFile(join(dir, prefix, "cases/report.pdf"), "%PDF-1.4\n");
    }
    await mkdir(join(dir, "profile"));
    const scratch = join(dir, "scratch", "chat-fixture");
    await mkdir(scratch, { recursive: true });
    for (const page of ["bike_riding_zhu_bajie.html", "bike_pig_train.html"]) {
      await writeFile(join(scratch, page), "<!doctype html><title>Generated page</title>");
    }
    await writeFile(join(scratch, "real-report.pdf"), "%PDF-1.4\n");
    for (const page of ["bike_rides_bajie_on_train.html", "first.html", "docs/second.htm"]) {
      await writeFile(join(dir, page), "<!doctype html><title>Local preview</title>");
    }
    await writeFile(join(dir, "docs", "报告 one.pdf"), "%PDF-1.4\n");
    await Promise.all(["report.md", "report.md#L12"].map(name => writeFile(join(dir, "docs", name), name)));
    await build({
      entryPoints: [join(appDir, "test/fixtures/markdown-chat-reference.jsx")],
      outfile: join(dir, "renderer.js"), bundle: true, format: "esm", platform: "browser", jsx: "automatic",
      define: { FIXTURE_PROJECT: JSON.stringify(dir.replaceAll("\\", "/")), FIXTURE_SCRATCH: JSON.stringify(scratch),
        "import.meta.env.DEV": "false", "process.env.NODE_ENV": '"production"' },
      loader: { ".woff2": "file", ".woff": "file", ".ttf": "file" },
    });
    await writeFile(join(dir, "index.html"), `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'"><link rel="stylesheet" href="renderer.css"><div id="root"></div><script type="module" src="renderer.js"></script>`);
    const env = { ...process.env, PI_CHAT_FIXTURE: dir };
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout } = await promisify(execFile)(electronBinary, [join(appDir, "test/fixtures/markdown-chat-reference-runner.mjs")], { env, timeout: 60_000 });
    assert.match(stdout, /Chat destination user path passed/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
