import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const script = readFileSync(new URL("./release.mjs", import.meta.url), "utf8");

for (const branch of ["master", "main", "feature/release"]) {
  test(`release tagging ${branch === "main" ? "accepts" : "rejects"} ${branch}`, (t) => {
    const root = mkdtempSync(join(tmpdir(), "starai-release-branch-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "-b", branch);
    git("config", "user.name", "Release fixture");
    git("config", "user.email", "fixture@example.invalid");
    for (const directory of ["scripts", "apps/desktop", "packages/shared/src", "docs"]) {
      mkdirSync(join(root, directory), { recursive: true });
    }
    for (const file of ["package.json", "apps/desktop/package.json", "docs/package.json"]) {
      writeFileSync(join(root, file), JSON.stringify({ version: "0.0.6" }));
    }
    writeFileSync(join(root, "scripts/release.mjs"), script);
    // Documentation validation is an external edge covered by check-release-docs.
    writeFileSync(join(root, "scripts/check-release-docs.mjs"), "process.exit(0);\n");
    writeFileSync(join(root, "Cargo.toml"), '[workspace.package]\nversion = "0.0.6"\n');
    writeFileSync(join(root, "Cargo.lock"), 'name = "host-core"\nversion = "0.0.6"\n');
    writeFileSync(join(root, "packages/shared/src/protocol.ts"), 'export const APP_VERSION = "0.0.6";\n');
    git("add", "package.json", "apps", "packages", "docs", "scripts", "Cargo.toml", "Cargo.lock");
    git("commit", "-m", "Release fixture");
    const result = spawnSync(process.execPath, [join(root, "scripts/release.mjs"), "0.0.6", "--tag"], {
      cwd: root, encoding: "utf8",
    });
    if (branch === "main") {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(git("rev-parse", "v0.0.6"), git("rev-parse", "HEAD"));
      assert.match(result.stdout, /git push origin main v0\.0\.6/);
    } else {
      assert.equal(result.status, 1);
      assert.match(result.stderr, /release tag on main/);
      assert.equal(git("tag", "--list"), "");
    }
  });
}
