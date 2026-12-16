import { describe, expect, it } from "vitest";
import {
  DEFAULT_GROUP_MAX_ROUNDS,
  MAX_GROUP_MAX_ROUNDS,
  MIN_GROUP_MAX_ROUNDS,
  clampGroupMaxRounds,
  extractGroupMentions,
  hasGroupBroadcastMention,
  groupMentionHandle,
  resolveGroupMentions,
  normalizeGroupChatConfig,
  projectGroupHistoryForEmployee,
} from "./group-chat.js";

describe("group chat contracts and perspective projection", () => {
  it("keeps a local group avatar filename and ignores external, malformed and legacy values", () => {
    const group = { memberIds: ["a", "b"] };
    expect(normalizeGroupChatConfig({ ...group, avatarImage: " group-1.webp " }).avatarImage).toBe("group-1.webp");
    for (const avatarImage of [undefined, "", "../outside.png", "https://example.org/x.jpg", "data:image/png;base64,AAAA", "x.svg"]) {
      expect(normalizeGroupChatConfig({ ...group, avatarImage })).not.toHaveProperty("avatarImage");
    }
  });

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

  it("preserves old groups and bounds per-message participation preferences", () => {
    const legacy = normalizeGroupChatConfig({ memberIds: ["a", "b"] });
    expect(legacy).toMatchObject({ replyPolicy: "smart", maxTurns: 12 });
    expect(normalizeGroupChatConfig({ ...legacy, replyPolicy: "mentions", maxTurns: 0 }))
      .toMatchObject({ replyPolicy: "mentions", maxTurns: 1 });
    expect(normalizeGroupChatConfig({ ...legacy, maxTurns: 100 }).maxTurns).toBe(32);
    expect(normalizeGroupChatConfig({ ...legacy, maxTurns: Number.NaN }).maxTurns).toBe(12);
    expect(normalizeGroupChatConfig(JSON.parse('{"replyPolicy":"unexpected"}')).replyPolicy).toBe("smart");
  });

  it("recognizes standalone collective mentions without broadcasting addresses or longer handles", () => {
    for (const text of ["@所有人", "请 @全体成员，看看", "@全體成員", "@全體", "@ALL!", "@everyone hello"]) {
      expect(hasGroupBroadcastMention(text)).toBe(true);
    }
    for (const text of ["hello@all.com", "@allison", "@所有人的朋友", "@everyone_else", "@all.example"]) {
      expect(hasGroupBroadcastMention(text)).toBe(false);
    }
  });

  it("distinguishes duplicate names and reserved handles from file references and email", () => {
    const roster = [
      { id: "a", displayName: "Sam" }, { id: "b", displayName: "Sam" },
      { id: "c", displayName: "Everyone" }, { id: "d", displayName: "Alex Lee" },
    ];
    expect(roster.map((member) => groupMentionHandle(member, roster))).toEqual(["a", "b", "c", "Alex Lee"]);
    expect(resolveGroupMentions("@Sam @Alex Lee、@b @unknown", roster))
      .toEqual({ ids: ["d", "b"], unresolved: true });
    expect(resolveGroupMentions("See @docs/file.md and sam@example.com", roster))
      .toEqual({ ids: [], unresolved: false });
    const reserved = { id: "all", displayName: "All" };
    const handle = `@${groupMentionHandle(reserved, [reserved])}`;
    expect(hasGroupBroadcastMention(handle)).toBe(false);
    expect(extractGroupMentions(handle, [reserved])).toEqual(["all"]);
  });

  it("tracks the current user body inside a merged turn without confusing repeated paths or empty captions", () => {
    const peer = { role: "assistant" as const, senderEmployeeId: "peer", content: "same @view.png" };
    for (const content of ["same @view.png", ""]) {
      const input = { role: "user" as const, content };
      const history = [peer, input, peer];
      const [turn] = projectGroupHistoryForEmployee(history, "designer", input);
      const start = "[peer]:\nsame @view.png\n\n[用户]:\n".length;
      expect(turn!.inputRange).toEqual({ start, end: start + content.length });
      expect(turn!.content.slice(start, start + content.length)).toBe(content);
      expect(turn!.content.slice(start + content.length)).toBe("\n\n[peer]:\nsame @view.png");
      expect(projectGroupHistoryForEmployee(history, "designer")[0]).not.toHaveProperty("inputRange");
    }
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
