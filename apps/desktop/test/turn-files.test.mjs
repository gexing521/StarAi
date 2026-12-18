import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";
register(new URL("./helpers/ts-import-hooks.mjs", import.meta.url));
const { turnFiles } = await import("../src/lib/turn-files.ts");
const root = "/data/scratch/owner";
const path = "actual.html";
const write = (overrides = {}) => ({
  role: "tool", toolName: "Write", toolStatus: "success",
  toolResult: { details: { root: "workspace", review: { version: 1, snapshotId: "snap", messageId: "id",
    root, path, state: "active", status: "added", operation: "write", additions: 1, deletions: 0, ...overrides } } },
});
const preview = { role: "tool", toolName: "BrowserPreview", toolStatus: "success", toolArgs: { path } };
const answer = "[different.html](qw-file://workspace/artifacts/.versions/output_001.html)";

test("a single preview must follow the final active write of that path", () => {
  assert.equal(turnFiles([write(), preview], answer).outputs[0].previewed, true);
  for (const tools of [[], [preview], [preview, write()], [write(), { ...preview, toolStatus: "error" }],
    [write({ state: "rolledBack" }), preview], [write({ status: "deleted" }), preview],
    [write(), preview, write({ path: "later.html" })], [write(), preview, { ...preview, toolArgs: { path: "other.html" } }],
    [write({ path: "../outside.html" }), { ...preview, toolArgs: { path: "../outside.html" } }]]) {
    assert.ok(!turnFiles(tools, answer).outputs[0]?.previewed);
  }
});

test("output reconciliation is independent of provider, directory, version and file format", () => {
  for (const ext of ["html", "pdf", "docx", "pptx", "csv", "mp4", "png", "zip"]) {
    for (const mount of ["qw-file://workspace/", "sandbox:/mnt/data/", "computer:///mnt/user-data/outputs/"]) {
      const ref = `any/report one.${ext}`;
      const source = `[not-the-name](${mount}any/report%20one.${ext})`;
      const written = `export/actual.${ext}`;
      const changes = [write({ path: written }), write({ path: written })];
      assert.deepEqual(turnFiles(changes, source).outputs, [{ ref, candidate: { path: written, root }, previewed: false }]);
      assert.equal(turnFiles([...changes, write({ path: `other.${ext}` })], source).outputs[0].candidate, undefined);
      assert.equal(turnFiles([...changes, write({ path: written, status: "deleted" })], source).outputs[0].candidate, undefined);
      assert.equal(turnFiles([], source).outputs[0].ref, ref);
    }
  }
});

test("multiple outputs match by unique name, never by order or label", () => {
  const source = "[b.pdf](sandbox:/mnt/data/nested/a.pdf) [a.pdf](qw-file://workspace/b.pdf)";
  const pair = [write({ path: "b.pdf" }), write({ path: "a.pdf" })];
  assert.deepEqual(turnFiles(pair, source).outputs.map(o => o.candidate?.path), ["a.pdf", "b.pdf"]);
  assert.equal(turnFiles([...pair, write({ path: "two/a.pdf" })], source).outputs[0].candidate, undefined);
  assert.equal(turnFiles([write({ path: "other.pdf" })], source).outputs[0].candidate, undefined);
  for (const text of ["[bad](qw-file://unknown/a.pdf)", "[web](https://example.org/a.pdf)", "`[example](sandbox:/mnt/data/a.pdf)`", "[bad](sandbox:/mnt/data/../a.pdf)"]) {
    assert.deepEqual(turnFiles(pair, text).outputs, []);
  }
});

test("replays successful tool paths even for inline references without a matching review", () => {
  const ref = "docs/plans/技术评审.md";
  const full = `/project/subproject/${ref}`;
  const tools = [
    { ...preview, toolStatus: "error", toolArgs: { path: `/project/wrong/${ref}` } },
    { ...preview, toolArgs: { path: full } },
    { role: "tool", toolName: "Bash", toolStatus: "success", toolArgs: { command: "ignored" },
      toolResult: { details: { stdout: `/project/ignore/${ref}` } } },
    write({ path: "helper.css" }),
  ];
  const files = turnFiles(tools, `Updated \`${ref}\``);
  assert.deepEqual(files.evidenceFor(ref), [full]);
  assert.deepEqual(files.evidenceFor("wrong/技术评审.md"), []);
  assert.deepEqual(files.evidenceFor("../技术评审.md"), []);
  assert.deepEqual(files.outputs, []);
});

test("file evidence is scoped to the turn and drops deleted, rolled back or failed entries", () => {
  const read = { ...preview, toolName: "Read", toolArgs: { path: "nested/actual.html" },
    toolResult: { details: { path: "nested/actual.html", root: "workspace" } } };
  const tools = [read, write({ path: "nested/code.ts" }),
    { ...read, toolStatus: "denied", toolArgs: { path: "other/actual.html" } }];
  const files = turnFiles(tools, "");
  assert.deepEqual(files.evidenceFor("actual.html"), ["nested/actual.html"]);
  assert.deepEqual(files.evidenceFor("code.ts"), [`${root}/nested/code.ts`]);
  for (const change of [{ state: "rolledBack" }, { status: "deleted" }]) {
    assert.deepEqual(turnFiles([...tools, write({ path: "nested/code.ts", ...change })], "").evidenceFor("code.ts"), []);
  }
  assert.deepEqual(turnFiles([], "").evidenceFor("actual.html"), []);
});

test("media and structured output records locate only successful files", () => {
  const tools = [
    ["GenerateImages", { kind: "generated-images", results: [{ status: "succeeded", path: "assets/out.png" }, { status: "failed", path: "bad/out.png" }] }],
    ["GenerateVideo", { kind: "generated-video", result: { status: "succeeded", path: "assets/out.mp4" } }],
    ["GenerateAudio", { kind: "generated-audio", files: [{ path: "assets/out.mp3" }] }],
    ["Bash", { exitCode: 0, outputFiles: ["assets/out.zip"] }],
    ["Bash", { exitCode: 1, outputFiles: ["bad/out.zip"] }],
    ["plugin_export", { outputFiles: [{ path: "assets/out.csv" }] }],
  ].map(([toolName, details]) => ({ role: "tool", toolStatus: "success", toolName, toolResult: { details } }));
  const files = turnFiles(tools, "");
  assert.equal(files.hasDeliveries, true);
  for (const ext of ["png", "mp4", "mp3", "zip", "csv"]) assert.deepEqual(files.evidenceFor(`out.${ext}`), [`assets/out.${ext}`]);
  assert.equal(turnFiles([preview], "").hasDeliveries, false);
  assert.deepEqual(turnFiles([{ ...preview, parentToolCallId: "child" }], "").evidenceFor(path), []);
});
