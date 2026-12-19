import { describe, expect, it } from "vitest";
import {
  DEFAULT_GROUP_MAX_ROUNDS,
  MAX_GROUP_MAX_ROUNDS,
  MIN_GROUP_MAX_ROUNDS,
  asksGroupUser,
  groupUserQuestion,
  clampGroupMaxRounds,
  extractGroupMentions,
  hasGroupBroadcastMention,
  groupMentionHandle,
  resolveGroupMentions,
  normalizeGroupChatConfig,
  moveGroupMember,
  projectGroupHistoryForEmployee,
} from "./group-chat.js";

describe("group chat contracts and perspective projection", () => {
  it("recognizes closing decisions, not quoted examples, peer questions or commentary", () => {
    for (const text of [
      "**你想怎么处理 Taylor Swift 的歌？**\n\n- **选 A**\n- 直接出 Word 文档",
      "@用户 请选择：\n1. 第一首\n2. 第二首", "### 請選擇：\nA. 第一首\nB. 第二首",
      "你更倾向哪一版？", "要我继续吗？", "Which option do you prefer?\n* A\n* B",
      "**@User**: Which one?\n- A\n- B", "你希望先做哪个？\n|选项|说明|\n|---|---|\n|A|先做|\n|B|后做|",
    ]) expect(asksGroupUser(text), text).toBe(true);
    for (const text of [
      "为什么要这么做？", "你想怎么做？\n我已经决定了。", "@江律 你想选哪一首？\n- A\n- B",
      "引用示例：你想怎么做？", "> 你更倾向哪一版？", "```text\n@用户 请选择：\n- A\n- B",
      "    @用户 请选择", "`你想怎么做？`", "需要确认费用。", "用户想怎么做？", "大家觉得怎样？",
    ]) expect(asksGroupUser(text), text).toBe(false);
  });

  it("only corroborates user dependencies, not internal decisions or quoted instructions", () => {
    const members = [{ id: "art", displayName: "唐粒" }, { id: "director", displayName: "洛音" }];
    for (const text of ["请您确认本次费用。", "需要用户授权后再运行。", "請確認是否允許寫入", "Please approve the cost."]) {
      expect(asksGroupUser(text, members), text).toBe(true);
    }
    for (const text of ["Awaiting your approval of the cost.", "Need your color selection.", "等待您的决定。"]) {
      expect(groupUserQuestion(text, members, "supervised"), text).toBeDefined();
    }
    for (const text of ["要洛音定，暂标待确认。", "@洛音 请确认下一帧。", "@唐粒 你选哪一个？", "示例：请确认费用。",
      "@用户", "**@User**:", "交接完成。\n@用戶：",
      "Waiting for art approval.", "> Please confirm the cost.", "```\nNeed your approval.", "    需要您的授权。", "`请确认费用。`",
      "@洛音 Need your approval.", "待确认：重渲时间。", "需要确认费用。", "We already have your approval."]) {
      expect(groupUserQuestion(text, members, "supervised"), text).toBeUndefined();
    }
  });

  it("distinguishes a proposed handoff from an ordinary decision and quoted or peer text", () => {
    const members = [{ id: "dev", displayName: "陈默" }, { id: "pm", displayName: "苏禾" }];
    for (const question of [
      "视觉方向已确认完毕，是否现在请 @陈默 开始实现代码？",
      "**@用户** 是否交给 @陈默 接手？",
      "交接对象：@陈默\n现在开始制作吗？",
      "@陈默 请按方案实现页面。\n\n@用户 现在开始制作吗？",
      "@User Should I hand this over to @dev?",
    ]) expect(groupUserQuestion(question, members)?.handoff, question).toEqual({ targetId: "dev" });
    const retry = "我没有改动任何内容——需要我直接重试同样的写入，还是你先在本地确认一下这条拦截规则再告诉我怎么处理？";
    expect(asksGroupUser(retry)).toBe(true);
    expect(groupUserQuestion(retry)?.handoff).toBeUndefined();
    for (const quote of ["> ", "    ", "示例：", "@苏禾 ", "```text\n"]) {
      expect(asksGroupUser(`${quote}视觉方向已确认完毕，是否现在请 @陈默 开始实现代码？`, members)).toBe(false);
    }
    for (const question of ["@用户 你觉得 @陈默 的设计如何？", "`交接对象：@陈默`\n现在开始制作吗？",
      "> 交接对象：@陈默\n现在开始制作吗？", "```\n交接对象：@陈默\n```\n现在开始制作吗？",
      "交接对象：@陈默\n你想改哪个配色？", "是否请 @陈默 还是 @苏禾 来接手？"]) {
      expect(groupUserQuestion(question, members)?.handoff?.targetId, question).toBeUndefined();
    }
  });

  it("bounds shared notes and ignore lists while retaining independent group preferences", () => {
    const group = { memberIds: ["a", "b"] };
    const legacy = normalizeGroupChatConfig(group);
    expect(legacy.contextBudget).toBeUndefined();
    expect(legacy.recallHistory).not.toBe(false);
    expect(legacy.autoMemory).not.toBe(false);
    for (const contextBudget of [12000, 24000, 48000] as const) {
      const config = normalizeGroupChatConfig({ ...group, contextBudget, autoMemory: false, recallHistory: false,
        groupMemory: "  Team note  ", ignoredDecisions: [...Array.from({ length: 70 }, (_, i) => `n${i}`), "x".repeat(129)] });
      expect(config).toMatchObject({ contextBudget, groupMemory: "Team note", autoMemory: false, recallHistory: false });
      expect(config.ignoredDecisions).toHaveLength(64);
      expect(config.ignoredDecisions?.at(-1)).toBe("n69");
    }
    expect(normalizeGroupChatConfig({ ...group, groupMemory: "字".repeat(2401) }).groupMemory).toBeUndefined();
    expect(normalizeGroupChatConfig({ ...group, groupMemory: "x".repeat(12000) }).groupMemory).toHaveLength(12000);
    expect(normalizeGroupChatConfig(JSON.parse('{"contextBudget":99999}')).contextBudget).toBeUndefined();
  });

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
    expect(resolveGroupMentions("@{d} lead the team @{missing}", roster))
      .toEqual({ ids: ["d"], unresolved: true });
    expect(resolveGroupMentions("See @docs/file.md and sam@example.com", roster))
      .toEqual({ ids: [], unresolved: false });
    const sample = "```java\n@Override\n```\n> @everyone hello\nExample: `@unknown example`";
    expect(resolveGroupMentions(`${sample}\n@b review`, roster)).toEqual({ ids: ["b"], unresolved: false });
    expect(hasGroupBroadcastMention(sample)).toBe(false);
    expect(hasGroupBroadcastMention(`${sample}\n@everyone review`)).toBe(true);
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

  it("moves a member one step and keeps the implicit leader", () => {
    const config = normalizeGroupChatConfig({ memberIds: ["a", "b", "c"], mode: "handoff" });
    const legacy = { ...config, leaderId: undefined };
    const moved = moveGroupMember(legacy, "a", 1);
    expect(moved.memberIds).toEqual(["b", "a", "c"]);
    // The first member led implicitly; moving it does not hand leadership to someone else.
    expect(moved.leaderId).toBe("a");
    expect(moveGroupMember(config, "c", -1).memberIds).toEqual(["a", "c", "b"]);
    // The ends and unknown members are no-ops that return the same config.
    expect(moveGroupMember(config, "a", -1)).toBe(config);
    expect(moveGroupMember(config, "c", 1)).toBe(config);
    expect(moveGroupMember(config, "ghost", 1)).toBe(config);
  });
});

it("defaults new and legacy stock handoffs to continuous without overriding saved limits", () => {
  const group = { memberIds: ["a", "b"], mode: "handoff" as const, maxRunTokens: 50_000 };
  for (const raw of [group, { ...group, maxRounds: 4, maxTurns: 12 }]) {
    const current = normalizeGroupChatConfig(raw);
    expect(current).toMatchObject({ ...group, continuousHandoff: true, maxTurns: 12 });
    expect(normalizeGroupChatConfig(current)).toEqual(current);
  }
  for (const maxTurns of [1, 5, 24]) {
    expect(normalizeGroupChatConfig({ ...group, maxTurns })).toMatchObject({ maxTurns, continuousHandoff: false });
    expect(normalizeGroupChatConfig({ ...group, maxTurns, continuousHandoff: true })).toMatchObject({ maxTurns, continuousHandoff: true });
  }
  for (const invalid of ["true", 1, null, {}]) {
    const raw = JSON.parse(JSON.stringify({ ...group, continuousHandoff: invalid }));
    expect(normalizeGroupChatConfig(normalizeGroupChatConfig(raw)).continuousHandoff).toBe(false);
  }
});

it("retains an explicit standard handoff across mode changes and storage round trips", () => {
  const standard = normalizeGroupChatConfig({ memberIds: ["a", "b"], mode: "handoff", maxTurns: 12, continuousHandoff: false });
  expect(standard.continuousHandoff).toBe(false);
  for (const mode of ["discuss", "parallel", "debate"] as const) {
    const other = normalizeGroupChatConfig({ ...standard, mode });
    const restored = normalizeGroupChatConfig({ ...JSON.parse(JSON.stringify(other)), mode: "handoff" });
    expect(restored).toEqual(standard);
    expect(normalizeGroupChatConfig({ mode })).not.toHaveProperty("continuousHandoff");
  }
});
