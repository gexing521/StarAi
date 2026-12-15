import { describe, expect, it } from "vitest";
import {
  DEFAULT_GROUP_MAX_ROUNDS,
  MAX_GROUP_MAX_ROUNDS,
  MIN_GROUP_MAX_ROUNDS,
  clampGroupMaxRounds,
  extractGroupMentions,
  normalizeGroupChatConfig,
  projectGroupHistoryForEmployee,
} from "./group-chat.js";

describe("group chat contracts and perspective projection", () => {
  it("normalizes group config with deduplicated members, bounded rounds, and valid leader/mutes", () => {
    const config = normalizeGroupChatConfig({
      memberIds: ["suhe", "luming", "suhe", "  "],
      leaderId: "ghost",
      mode: "handoff",
      mutedIds: ["luming", "ghost"],
      maxRounds: 99,
      sharedKnowledgePaths: ["/docs/a.md", "/docs/a.md", "bad\0path"],
    });
    expect(config.memberIds).toEqual(["suhe", "luming"]);
    expect(config.leaderId).toBe("suhe");
    expect(config.mutedIds).toEqual(["luming"]);
    expect(config.maxRounds).toBe(MAX_GROUP_MAX_ROUNDS);
    expect(config.sharedKnowledgePaths).toEqual(["/docs/a.md"]);
    expect(clampGroupMaxRounds(undefined)).toBe(DEFAULT_GROUP_MAX_ROUNDS);
    expect(clampGroupMaxRounds(0)).toBe(MIN_GROUP_MAX_ROUNDS);
  });

  it("projects group history so only the target employee's replies stay assistant and consecutive user turns merge", () => {
    const history = projectGroupHistoryForEmployee(
      [
        { role: "user", content: "先讨论首期范围" },
        {
          role: "assistant",
          senderEmployeeId: "suhe",
          senderSnapshot: { displayName: "苏禾", role: "产品总监" },
          content: "建议做 3 个核心动作。",
        },
        {
          role: "assistant",
          senderEmployeeId: "luming",
          senderSnapshot: { displayName: "陆鸣", role: "架构师" },
          content: "可以复用现有 SQLite 表。",
        },
        {
          role: "assistant",
          senderEmployeeId: "linche",
          senderSnapshot: { displayName: "林澈", role: "设计师" },
          content: "报错内容不应进入上下文",
          status: "error",
        },
      ],
      "suhe",
    );

    expect(history).toEqual([
      { role: "user", content: "[用户]:\n先讨论首期范围" },
      { role: "assistant", content: "建议做 3 个核心动作。" },
      { role: "user", content: "[陆鸣 · 架构师]:\n可以复用现有 SQLite 表。" },
    ]);

    const forLinche = projectGroupHistoryForEmployee(
      [
        { role: "user", content: "先讨论首期范围" },
        {
          role: "assistant",
          senderEmployeeId: "suhe",
          senderSnapshot: { displayName: "苏禾", role: "产品总监" },
          content: "建议做 3 个核心动作。",
        },
      ],
      "linche",
    );
    expect(forLinche).toHaveLength(1);
    expect(forLinche[0]!.role).toBe("user");
    expect(forLinche[0]!.content).toContain("[用户]:");
    expect(forLinche[0]!.content).toContain("[苏禾 · 产品总监]:");
  });

  it("extracts explicit @mentions while ignoring email addresses", () => {
    const members = [
      { id: "suhe-pm", displayName: "苏禾", name: "suhe-pm" },
      { id: "luming-arch", displayName: "陆鸣", name: "luming-arch" },
      { id: "alex", displayName: "Alex", name: "alex" },
    ];
    expect(
      extractGroupMentions(
        "请联系 admin@alex.com，另外 @陆鸣 和 @苏禾 一起看下方案，顺便 @Alex 补充。",
        members,
      ),
    ).toEqual(["luming-arch", "suhe-pm", "alex"]);
    expect(extractGroupMentions("发邮件到 foo@alex.com 即可", members)).toEqual([]);
  });
});
