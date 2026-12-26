import { describe, expect, it } from "vitest";
import {
  EMPLOYEE_AVATAR_TONES,
  EMPLOYEE_STARTER_PRESETS,
  PREVIOUS_EMPLOYEE_STARTER_PRESETS,
  STARTER_EMPLOYEE_TEAMS,
  PREVIOUS_STARTER_EMPLOYEE_TEAMS,
  defaultEmployeeAvatarGlyph,
  defaultEmployeeAvatarTone,
  deriveEmployeePermissionPreset,
  employeeAvatarUrl,
  employeeBundleElevatedPermissionIds,
  employeeCanMutate,
  employeeProfileFromSubagentRecord,
  extractEmployeeMemoryDirectives,
  isSafeEmployeeAvatarFilename,
  parseSubagentDefinition,
  portableModelHint,
  sanitizeEmployeeForExport,
  stripEmployeeMemoryTags,
  toolsForEmployeePermissionPreset,
  validateBundleRelativePath,
  validateEmployeeBundleManifest,
} from "./index.js";

describe("employee profile & presets", () => {
  it("upgrades legacy subagent records with deterministic avatar defaults and permission preset", () => {
    const profile = employeeProfileFromSubagentRecord({
      id: "code-reviewer",
      name: "code-reviewer",
      description: "Reviews pull requests",
      enabled: true,
      tools: ["Read", "Glob", "Grep"],
      path: "/Users/test/.agents/subagents/code-reviewer.md",
      sizeBytes: 120,
      createdAt: "2026-12-15T00:00:00.000Z",
      updatedAt: "2026-12-15T00:00:00.000Z",
    });
    expect(profile.displayName).toBe("code-reviewer");
    expect(EMPLOYEE_AVATAR_TONES).toContain(profile.avatarTone);
    expect(profile.avatarTone).toBe(defaultEmployeeAvatarTone("code-reviewer"));
    expect(profile.avatarGlyph).toBe("C");
    expect(profile.permissionPreset).toBe("readonly");
    expect(employeeCanMutate(profile)).toBe(false);
    expect(profile.knowledgeSources).toEqual([]);
    expect(profile.memoryEnabled).toBe(false);
  });

  it("parses extended employee metadata in subagent frontmatter backwards-compatibly", () => {
    const raw = `---
name: suhe-pm
displayName: 苏禾
role: 产品总监
category: product
avatarTone: indigo
avatarGlyph: 苏
avatarImage: suhe-pm-a1b2c3d4.png
permissionPreset: readonly
description: 负责需求拆解与体验把控
tools: Read, Glob, Grep
alwaysOnKnowledge:
  - /docs/prd-rules.md
knowledgeSources:
  - /docs/prd-rules.md
  - /docs/research/
memoryEnabled: true
skills:
  - brainstorming
mcpServers:
  - linear
---
你是苏禾，资深产品总监。
`;
    const parsed = parseSubagentDefinition(raw, {
      source: "user",
      fallbackName: "suhe-pm",
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.definition.displayName).toBe("苏禾");
    expect(parsed.definition.role).toBe("产品总监");
    expect(parsed.definition.avatarTone).toBe("indigo");
    expect(parsed.definition.avatarGlyph).toBe("苏");
    expect(parsed.definition.avatarImage).toBe("suhe-pm-a1b2c3d4.png");
    expect(parsed.definition.permissionPreset).toBe("readonly");
    expect(parsed.definition.memoryEnabled).toBe(true);
    expect(parsed.definition.skills).toEqual(["brainstorming"]);
    expect(parsed.definition.mcpServers).toEqual(["linear"]);
    expect(parsed.definition.knowledgeSources).toEqual([
      { path: "/docs/prd-rules.md", alwaysOn: true },
      { path: "/docs/research/" },
    ]);
  });

  it("maps permission presets and starter teams consistently", () => {
    expect(deriveEmployeePermissionPreset(toolsForEmployeePermissionPreset("readonly"))).toBe("readonly");
    expect(deriveEmployeePermissionPreset(toolsForEmployeePermissionPreset("edit"))).toBe("edit");
    expect(deriveEmployeePermissionPreset(toolsForEmployeePermissionPreset("auto"))).toBe("auto");
    expect(defaultEmployeeAvatarGlyph("苏禾", "suhe")).toBe("苏");
    expect(isSafeEmployeeAvatarFilename("chenmo-1a2b3c4d.png")).toBe(true);
    expect(isSafeEmployeeAvatarFilename("../escape.png")).toBe(false);
    expect(isSafeEmployeeAvatarFilename("dir/file.png")).toBe(false);
    expect(isSafeEmployeeAvatarFilename("script.svg")).toBe(false);
    expect(employeeAvatarUrl("chenmo-1a2b3c4d.png")).toBe(
      "pi-media://employee-avatar/chenmo-1a2b3c4d.png",
    );
    expect(employeeAvatarUrl("data:image/png;base64,abc")).toBe(
      "data:image/png;base64,abc",
    );
    expect(employeeAvatarUrl("../evil.png")).toBeUndefined();

    expect(EMPLOYEE_STARTER_PRESETS).toHaveLength(12);
    expect(PREVIOUS_EMPLOYEE_STARTER_PRESETS).toHaveLength(16);
    expect(PREVIOUS_STARTER_EMPLOYEE_TEAMS).toHaveLength(5);
    expect(STARTER_EMPLOYEE_TEAMS).toHaveLength(4);
    expect(STARTER_EMPLOYEE_TEAMS[0]?.memberPresetIds).toEqual(["shenyan-director", "jianglv-sound", "moran-art", "chenmo-engineer"]);
    expect(new Set(EMPLOYEE_STARTER_PRESETS.map(p => p.recommendedGroupHint))).toEqual(new Set(["gpt顶级渠道"]));
    const allPresetIds = new Set(PREVIOUS_EMPLOYEE_STARTER_PRESETS.map(p => p.id));
    for (const team of STARTER_EMPLOYEE_TEAMS) {
      expect(team.memberPresetIds.length).toBeGreaterThanOrEqual(2);
      expect(allPresetIds.has(team.leaderPresetId)).toBe(true);
      for (const memberId of team.memberPresetIds) expect(allPresetIds.has(memberId)).toBe(true);
    }
  });
});

describe("employee share bundle validation", () => {
  it("sanitizes exported employees and rejects path traversal in knowledge archives", () => {
    expect(validateBundleRelativePath("knowledge/suhe-pm/prd.md")).toBe(true);
    expect(validateBundleRelativePath("../secret.txt")).toBe(false);
    expect(validateBundleRelativePath("/etc/passwd")).toBe(false);
    expect(validateBundleRelativePath("C:\\Windows\\win.ini")).toBe(false);
    expect(portableModelHint("starai-managed:group-1/claude-opus-5-5")).toBe("claude-opus-5-5");

    const profile = employeeProfileFromSubagentRecord({
      id: "luming-arch",
      name: "luming-arch",
      displayName: "陆鸣",
      role: "架构师",
      avatarTone: "cyan",
      permissionPreset: "edit",
      description: "负责系统架构",
      enabled: true,
      tools: ["Read", "Glob", "Grep", "Edit", "Write"],
      model: "starai-managed:gpt-top/gpt-6.3-astra",
      knowledgeSources: [{ path: "/Users/secret/private/spec.md", alwaysOn: true }],
      memoryEnabled: true,
      path: "/Users/secret/.agents/subagents/luming-arch.md",
      sizeBytes: 300,
      createdAt: "2026-12-15T00:00:00.000Z",
      updatedAt: "2026-12-15T00:00:00.000Z",
    });

    const entry = sanitizeEmployeeForExport(profile, "你是陆鸣。", [
      { archivePath: "knowledge/luming-arch/spec.md", label: "spec.md", alwaysOn: true },
      { archivePath: "../evil.md", label: "evil.md" },
    ]);
    expect(entry.modelHint).toBe("gpt-6.3-astra");
    expect(JSON.stringify(entry)).not.toContain("/Users/secret");
    expect(entry.knowledgeFiles).toEqual([
      { archivePath: "knowledge/luming-arch/spec.md", label: "spec.md", alwaysOn: true },
    ]);

    const validated = validateEmployeeBundleManifest({
      format: "starai-team-bundle",
      version: 1,
      exportedAt: "2026-12-15T12:00:00.000Z",
      employees: [entry],
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(employeeBundleElevatedPermissionIds(validated.manifest)).toEqual(["luming-arch"]);

    const bad = validateEmployeeBundleManifest({
      format: "starai-team-bundle",
      version: 1,
      employees: [
        {
          ...entry,
          knowledgeFiles: [{ archivePath: "outside/escape.md", label: "escape.md" }],
        },
      ],
    });
    expect(bad.ok).toBe(false);
  });
});

describe("zero-extra-call employee memory tag parsing", () => {
  it("extracts additions and forget directives while filtering secrets and preserving code blocks", () => {
    const raw = [
      "好的，后续 PRD 我都会按三段式结构输出。",
      "```html",
      "<employee_memory>这是代码块示例，不应被提取</employee_memory>",
      "```",
      "",
      "<employee_memory>",
      "- 用户偏好 PRD 按背景/方案/验收三段式输出",
      "- api_key=sk-1234567890abcdefghijklmnop",
      "- 正式发布固定走 master 分支",
      "</employee_memory>",
      '<employee_memory action="forget">旧版周报模板</employee_memory>',
    ].join("\n");

    const extracted = extractEmployeeMemoryDirectives(raw);
    expect(extracted.hasDirectives).toBe(true);
    expect(extracted.additions).toEqual([
      "用户偏好 PRD 按背景/方案/验收三段式输出",
      "正式发布固定走 master 分支",
    ]);
    expect(extracted.removals).toEqual(["旧版周报模板"]);
    expect(extracted.cleanedText).toContain("好的，后续 PRD 我都会按三段式结构输出。");
    expect(extracted.cleanedText).toContain("<employee_memory>这是代码块示例，不应被提取</employee_memory>");
    expect(extracted.cleanedText).not.toContain("正式发布固定走 master 分支");
    expect(extracted.cleanedText).not.toContain("旧版周报模板");
  });

  it("hides incomplete streaming memory tails without corrupting normal angle brackets", () => {
    expect(
      stripEmployeeMemoryTags("正常回复 a < b 且 <div>ok</div>", {
        stripIncompleteTail: true,
      }),
    ).toBe("正常回复 a < b 且 <div>ok</div>");
    expect(
      stripEmployeeMemoryTags("已经整理完毕。\n<employee_mem", {
        stripIncompleteTail: true,
      }),
    ).toBe("已经整理完毕。");
    expect(
      stripEmployeeMemoryTags("已经整理完毕。\n<employee_memory>\n- 正在流式输出的记忆", {
        stripIncompleteTail: true,
      }),
    ).toBe("已经整理完毕。");
  });
});
