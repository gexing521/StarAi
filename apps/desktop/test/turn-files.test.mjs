import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { turnFiles } = await import("../src/lib/turn-files.ts");

const ref = "artifacts/.versions/output_001.html";
const answer = `[different.html](qw-file://workspace/${ref})`;
const root = "/data/scratch/owner";
const path = "actual.html";
const write = (overrides = {}) => ({
  role: "tool", toolName: "Write", toolStatus: "success",
  toolResult: { details: { root: "workspace", review: { version: 1, snapshotId: "snap", messageId: "id",
    root, path, state: "active", status: "added", operation: "write", additions: 1, deletions: 0, ...overrides } } },
});
const preview = { role: "tool", toolName: "BrowserPreview", toolStatus: "success", toolArgs: { path } };

test("version recovery requires the last HTML mutation to be active and subsequently previewed", () => {
  assert.deepEqual(turnFiles([write(), preview], answer).preview, { ref, root, path });
  for (const tools of [[], [preview], [preview, write()], [write(), { ...preview, toolStatus: "error" }],
    [write({ state: "rolledBack" }), preview], [write({ status: "deleted" }), preview],
    [write(), preview, write({ path: "later.html" })], [write(), preview, { ...preview, toolArgs: { path: "other.html" } }],
    [write({ path: "../outside.html" }), { ...preview, toolArgs: { path: "../outside.html" } }]]) {
    assert.equal(turnFiles(tools, answer).preview, undefined);
  }
});

test("ordinary, ambiguous and non-version links do not alias the last preview", () => {
  for (const source of [`[page](${ref})`, `${answer} [other](other.html)`, `${answer} ${answer}`,
    answer.replace("_001", ""), answer.replace("workspace", "other"), answer.replace("_001.html", "_001.pdf")]) {
    assert.equal(turnFiles([write(), preview], source).preview, undefined, source);
  }
});
