import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { TextReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js/index-native.js";

import {
  exportEmployeeBundle,
  prepareEmployeeBundleImport,
  previewEmployeeBundle,
} from "../electron/main/services/employee-bundle-service.ts";

test("export strips secrets and machine paths; import downgrades elevated permissions unless approved", async () => {
  const work = mkdtempSync(join(tmpdir(), "starai-bundle-"));
  try {
    const docsDir = join(work, "docs");
    mkdirSync(docsDir, { recursive: true });
    writeFileSync(join(docsDir, "style-guide.md"), "# Visual Rules\nUse Aurora duotone accents.\n", "utf8");
    writeFileSync(join(docsDir, ".env"), "API_KEY=should-never-be-exported\n", "utf8");
    writeFileSync(join(docsDir, "private.key"), "PRIVATE KEY CONTENT", "utf8");

    const zipPath = join(work, "product-team.starai-team.zip");
    const exported = await exportEmployeeBundle({
      outputPath: zipPath,
      includeKnowledge: true,
      employees: [
        {
          profile: {
            id: "suhe-pm",
            name: "suhe-pm",
            displayName: "苏禾",
            role: "产品总监",
            category: "product",
            avatarTone: "indigo",
            avatarGlyph: "苏",
            description: "负责需求拆解与验收标准",
            tools: ["Read", "Grep", "Glob"],
            permissionPreset: "readonly",
            model: "starai/claude-sonnet-4-6",
            knowledgeSources: [{ path: docsDir, label: "设计规范", alwaysOn: true }],
            memoryEnabled: true,
            enabled: true,
            scope: "all",
          },
          body: "你是产品总监苏禾，专注用户价值与边界澄清。",
        },
        {
          profile: {
            id: "chenmo-eng",
            name: "chenmo-eng",
            displayName: "陈默",
            role: "全栈工程师",
            category: "engineering",
            avatarTone: "emerald",
            avatarGlyph: "陈",
            description: "负责落地实现与测试",
            tools: ["Read", "Grep", "Glob", "Edit", "Write", "Bash"],
            permissionPreset: "edit",
            model: "starai/gpt-5.4",
            knowledgeSources: [],
            memoryEnabled: false,
            enabled: true,
            scope: "all",
          },
          body: "你是全栈工程师陈默。",
        },
      ],
      team: {
        name: "产品研发铁三角",
        mode: "handoff",
        memberIds: ["suhe-pm", "chenmo-eng"],
        leaderId: "suhe-pm",
        maxRounds: 4,
      },
    });

    assert.equal(exported.employeeCount, 2);
    assert.equal(exported.knowledgeFileCount, 1);
    assert.ok(exported.skippedFiles.some((s) => s.includes(".env")));
    assert.ok(exported.skippedFiles.some((s) => s.includes("private.key")));
    assert.equal(exported.manifest.employees[0].modelHint, "claude-sonnet-4-6");
    assert.ok(!JSON.stringify(exported.manifest).includes(work));

    const preview = await previewEmployeeBundle(zipPath, ["suhe-pm"]);
    assert.deepEqual(preview.existingIds, ["suhe-pm"]);
    assert.deepEqual(preview.elevatedPermissionIds, ["chenmo-eng"]);
    assert.ok(preview.totalKnowledgeBytes > 0);

    const extractBase = join(work, "extracted-knowledge");
    // Import without approving elevated permissions -> chenmo-eng must downgrade to readonly!
    const planDefault = await prepareEmployeeBundleImport(zipPath, {
      existingEmployeeIds: ["suhe-pm"],
      conflictStrategy: "rename",
      approvedElevatedIds: [],
      availableModels: [{ providerId: "starai", modelId: "claude-sonnet-4-6" }],
      knowledgeBaseDir: extractBase,
    });

    const suhePlan = planDefault.planned.find((p) => p.sourceId === "suhe-pm");
    const chenmoPlan = planDefault.planned.find((p) => p.sourceId === "chenmo-eng");
    assert.equal(suhePlan.targetId, "suhe-pm-2");
    assert.equal(suhePlan.input.avatarImage, "starai-v1-suhe-pm.webp");
    assert.equal(chenmoPlan.input.avatarImage, undefined);
    assert.equal(suhePlan.input.model, "starai/claude-sonnet-4-6");
    assert.equal(suhePlan.input.knowledgeSources.length, 1);
    assert.ok(existsSync(suhePlan.input.knowledgeSources[0].path));
    assert.ok(readFileSync(suhePlan.input.knowledgeSources[0].path, "utf8").includes("Aurora"));

    assert.equal(chenmoPlan.downgradedPermission, true);
    assert.equal(chenmoPlan.input.permissionPreset, "readonly");
    assert.ok(!chenmoPlan.input.tools.includes("Bash"));

    // Import WITH explicit approval -> keeps edit preset.
    const planApproved = await prepareEmployeeBundleImport(zipPath, {
      existingEmployeeIds: [],
      approvedElevatedIds: ["chenmo-eng"],
      knowledgeBaseDir: extractBase,
    });
    const chenmoApproved = planApproved.planned.find((p) => p.sourceId === "chenmo-eng");
    assert.equal(chenmoApproved.downgradedPermission, false);
    assert.equal(chenmoApproved.input.permissionPreset, "edit");
    assert.ok(chenmoApproved.input.tools.includes("Edit"));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("preview rejects zip-slip archives containing path traversal entries", async () => {
  const work = mkdtempSync(join(tmpdir(), "starai-zipslip-"));
  try {
    const zipPath = join(work, "evil.starai-team.zip");
    const writer = new ZipWriter(new Uint8ArrayWriter(), {
      useWebWorkers: false,
      useCompressionStream: true,
    });
    await writer.add("../../../pwned.txt", new TextReader("evil"));
    const bytes = await writer.close();
    writeFileSync(zipPath, bytes);

    await assert.rejects(() => previewEmployeeBundle(zipPath), /Unsafe (?:archive path|filename)/i);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
