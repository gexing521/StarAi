import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  MAX_ALWAYS_ON_KNOWLEDGE_BYTES,
  appendEmployeeMemory,
  getEmployeeMemory,
  indexEmployeeKnowledge,
  loadEmployeeAlwaysOnKnowledge,
  readEmployeeKnowledgeFile,
  saveEmployeeMemory,
  searchEmployeeKnowledge,
} from "../electron/main/services/employee-knowledge-service.ts";

test("always-on knowledge respects the 8KB byte cap and produces citations", async () => {
  const dir = mkdtempSync(join(tmpdir(), "starai-know-always-"));
  try {
    const fileA = join(dir, "brand-guide.md");
    const fileB = join(dir, "overflow.md");
    writeFileSync(fileA, "Brand Tone: calm, crisp, human.\n".repeat(120), "utf8");
    writeFileSync(fileB, "Overflow detail line.\n".repeat(400), "utf8");

    const loaded = await loadEmployeeAlwaysOnKnowledge([
      { path: fileA, label: "Brand Guide", alwaysOn: true },
      { path: fileB, label: "Overflow Notes", alwaysOn: true },
    ]);

    assert.equal(loaded.truncated, true);
    assert.ok(loaded.bytesUsed <= MAX_ALWAYS_ON_KNOWLEDGE_BYTES + 32);
    assert.ok(loaded.text.includes("Brand Tone: calm, crisp, human."));
    assert.ok(loaded.citations.length >= 1);
    assert.equal(loaded.citations[0].locator, "always-on");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on-demand knowledge indexes, searches CSV/MD, and rejects escaping symlinks", async () => {
  const root = mkdtempSync(join(tmpdir(), "starai-know-bound-"));
  const outside = mkdtempSync(join(tmpdir(), "starai-know-outside-"));
  try {
    const boundDir = join(root, "docs");
    mkdirSync(boundDir, { recursive: true });
    const mdFile = join(boundDir, "prd.md");
    const csvFile = join(boundDir, "pricing.csv");
    writeFileSync(mdFile, "# StarAI Employees\nSupports custom role, knowledge, and group chat.\n", "utf8");
    writeFileSync(csvFile, "Tier,Price\nPro,29\nEnterprise,99\n", "utf8");

    const secretFile = join(outside, "secret.txt");
    writeFileSync(secretFile, "TOP_SECRET_CREDENTIAL_42", "utf8");
    const escapingLink = join(boundDir, "escape.txt");
    symlinkSync(secretFile, escapingLink);

    const indexed = await indexEmployeeKnowledge([{ path: boundDir, label: "Docs" }]);
    assert.equal(indexed.entries.length, 2);
    assert.ok(!indexed.entries.some((e) => e.path.includes("secret.txt")));

    const search = await searchEmployeeKnowledge([{ path: boundDir, label: "Docs" }], "Enterprise");
    assert.equal(search.hits.length, 1);
    assert.ok(search.hits[0].label.endsWith("pricing.csv"));

    const secretSearch = await searchEmployeeKnowledge(
      [{ path: boundDir, label: "Docs" }],
      "TOP_SECRET",
    );
    assert.equal(secretSearch.hits.length, 0);

    await assert.rejects(
      () => readEmployeeKnowledgeFile([{ path: boundDir, label: "Docs" }], escapingLink),
      /escapes bound sources/i,
    );

    const readOk = await readEmployeeKnowledgeFile([{ path: boundDir, label: "Docs" }], mdFile);
    assert.ok(readOk.file.content.includes("StarAI Employees"));
    assert.equal(readOk.citation.label, "prd.md");
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("per-employee memory is isolated by id and blocks path traversal ids", () => {
  const base = mkdtempSync(join(tmpdir(), "starai-mem-"));
  try {
    const empty = getEmployeeMemory("suhe-pm", base);
    assert.equal(empty.content, "");

    saveEmployeeMemory("suhe-pm", "# Notes\n- Keep PRD concise\n", base);
    const updated = appendEmployeeMemory("suhe-pm", "User prefers 3-bullet summaries", base);
    assert.ok(updated.content.includes("Keep PRD concise"));
    assert.ok(updated.content.includes("User prefers 3-bullet summaries"));

    const other = getEmployeeMemory("luming-architect", base);
    assert.equal(other.content, "");

    assert.throws(() => getEmployeeMemory("../escape", base), /Invalid employee id/i);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
