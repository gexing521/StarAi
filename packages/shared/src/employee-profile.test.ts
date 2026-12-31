import { describe, expect, it } from "vitest";
import { parseSubagentDefinition, stripEmployeeMemoryTags, isBundledStarterPortrait } from "./index.js";

describe("archived employee data", () => {
  it("allows only packaged portrait names", () => {
    expect(isBundledStarterPortrait("starai-v1-suhe-pm.webp")).toBe(true);
    expect(isBundledStarterPortrait("../starai-v1-suhe-pm.webp")).toBe(false);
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
