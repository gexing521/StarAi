import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  MAX_ALWAYS_ON_KNOWLEDGE_BYTES,
  MAX_EMPLOYEE_MEMORY_BYTES,
  appendEmployeeMemory,
  applyEmployeeMemoryIteration,
  getEmployeeMemory,
  indexEmployeeKnowledge,
  loadEmployeeAlwaysOnKnowledge,
  readEmployeeKnowledgeFile,
  saveEmployeeMemory,
  searchEmployeeKnowledge,
} from "../electron/main/services/employee-knowledge-service.ts";
import {
  buildEmployeeSystemContext,
  extractEmployeeQueryTerms,
} from "../electron/main/services/employee-prompt-helper.ts";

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

test("applyEmployeeMemoryIteration deduplicates, forgets outdated notes, and rotates oldest entries under 16KB", () => {
  const base = mkdtempSync(join(tmpdir(), "starai-mem-iter-"));
  try {
    const first = applyEmployeeMemoryIteration(
      "suhe-pm",
      {
        additions: [
          "用户偏好三段式 PRD 输出。",
          "使用旧版周报格式",
        ],
      },
      base,
    );
    assert.equal(first.changed, true);
    assert.equal(first.added, 2);

    // Repeating same fact (even without trailing punctuation) does not duplicate
    const dup = applyEmployeeMemoryIteration(
      "suhe-pm",
      { additions: ["用户偏好三段式 PRD 输出"] },
      base,
    );
    assert.equal(dup.changed, false);
    assert.equal(dup.added, 0);

    // Forget removes matching old bullet and adds new preference
    const updated = applyEmployeeMemoryIteration(
      "suhe-pm",
      {
        removals: ["旧版周报"],
        additions: ["周报改为按目标与风险双列呈现"],
      },
      base,
    );
    assert.equal(updated.changed, true);
    assert.equal(updated.removed, 1);
    assert.equal(updated.added, 1);
    assert.ok(!updated.record.content.includes("旧版周报"));
    assert.ok(updated.record.content.includes("周报改为按目标与风险双列呈现"));

    // Exceeding 16KB rotates oldest bullets while keeping newest entry intact
    const bulk = Array.from({ length: 120 }, (_, i) => `长期规则编号 ${i}：${"内容".repeat(45)}`);
    const rotated = applyEmployeeMemoryIteration("suhe-pm", { additions: bulk }, base);
    assert.ok(Buffer.byteLength(rotated.record.content, "utf8") <= MAX_EMPLOYEE_MEMORY_BYTES);
    assert.ok(rotated.record.content.includes("长期规则编号 119"));
    assert.ok(!rotated.record.content.includes("用户偏好三段式 PRD 输出"));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("mixed queries retain short business terms, later clauses and Latin identifiers in four searches", () => {
  const terms = extractEmployeeQueryTerms("帮我查一下今天的订单退款规则是什么，CRM，发票");
  assert.deepEqual(new Set(terms), new Set(["订单", "退款", "crm", "发票"]));
  assert.deepEqual(extractEmployeeQueryTerms("@demo How can I use Foo.Bar Foo.Bar?"), ["use", "foo.bar"]);
});

test("extractEmployeeQueryTerms tokenizes unspaced CJK queries and retrieves matching knowledge", async () => {
  const terms = extractEmployeeQueryTerms("@发布助手 帮我查一下企业站蓝绿发布与回滚策略");
  assert.ok(terms.length >= 2, `expected CJK grams, got ${JSON.stringify(terms)}`);
  assert.ok(terms.some((term) => term.includes("发布") || term.includes("回滚")));

  const root = mkdtempSync(join(tmpdir(), "starai-know-cjk-"));
  try {
    const doc = join(root, "deploy-runbook.md");
    writeFileSync(doc, "# 发布手册\n企业站采用蓝绿发布并在失败时执行一键回滚策略。\n", "utf8");
    const ctx = await buildEmployeeSystemContext({
      employee: {
        id: "ops-helper",
        displayName: "运维助手",
        role: "发布运维",
        category: "engineering",
        description: "负责发布与回滚",
        knowledgeSources: [{ path: root, label: "Runbooks", alwaysOn: false }],
        memoryEnabled: false,
      },
      body: "遵循发布规范。",
      queryHint: "帮我查一下企业站蓝绿发布与回滚策略",
    });
    assert.ok(ctx.systemPrompt.includes("与当前议题相关的本地知识检索摘录"));
    assert.ok(ctx.systemPrompt.includes("一键回滚策略"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
