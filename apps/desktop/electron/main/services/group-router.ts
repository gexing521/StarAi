import {
  DEFAULT_GROUP_MAX_TURNS,
  MAX_GROUP_PARALLEL_SPEAKERS,
  resolveGroupMentions,
  hasGroupBroadcastMention,
  type EmployeeProfile,
  type GroupChatConfig,
  type GroupRouteKind,
  type GroupRunState,
} from "@pi-desktop/shared";
import { discussionIntent, type GroupParticipationHistory } from "./group-discussion.ts";

export type GroupRoundPlan = {
  speakers: EmployeeProfile[];
  parallel: boolean;
  routeKind: GroupRouteKind;
  reason: string;
  doneAfterRound: boolean;
  instruction?: string;
  warnings: string[];
  notice?: GroupRunState["notice"];
};

export type LightweightRouterInput = {
  userText: string;
  recentTranscript: string;
  activeMembers: readonly EmployeeProfile[];
  alreadySpokenIds: readonly string[];
  recentSpeakerIds: readonly string[];
  remainingTurns: number;
  round: number;
  maxRounds: number;
  topic?: string;
};

export type LightweightRouterOutput = {
  nextSpeakers: string[];
  reason?: string;
  done?: boolean;
  summarize?: boolean;
};

export type LightweightRouterFn = (
  input: LightweightRouterInput,
) => Promise<LightweightRouterOutput | null>;

function pickLeader(
  config: GroupChatConfig,
  activeMembers: readonly EmployeeProfile[],
): EmployeeProfile | undefined {
  if (config.leaderId) {
    const found = activeMembers.find((m) => m.id === config.leaderId);
    if (found) return found;
  }
  return activeMembers[0];
}

function heuristicPickSpeakers(
  userText: string,
  activeMembers: readonly EmployeeProfile[],
  recent: readonly string[],
): EmployeeProfile[] {
  const lowered = userText.toLowerCase();
  const scored = activeMembers.map((member) => {
    let score = 0;
    const hay = `${member.displayName} ${member.role} ${member.category} ${member.description}`.toLowerCase();
    for (const token of lowered.split(/[\s,，。！？、;；:：/]+/).filter((t) => t.length >= 2)) {
      if (hay.includes(token)) score += 3;
    }
    if (/(ui|视觉|设计|原型|排版|交互|配色)/i.test(lowered) && /(design|设计|体验)/i.test(hay)) score += 6;
    if (/(架构|性能|数据库|api|接口|并发|安全|技术)/i.test(lowered) && /(architect|架构|工程|研发)/i.test(hay)) score += 6;
    if (/(需求|prd|拆解|排期|验收|用户|产品)/i.test(lowered) && /(product|产品|pm)/i.test(hay)) score += 6;
    if (/(代码|实现|重构|测试|bug|修复|写个)/i.test(lowered) && /(engineer|工程|开发)/i.test(hay)) score += 6;
    if (/(文案|宣传|海报|公告|润色|公众号|营销)/i.test(lowered) && /(writing|文案|增长|内容)/i.test(hay)) score += 6;
    if (/(调研|竞品|对比|github|方案|报告)/i.test(lowered) && /(research|调研|分析)/i.test(hay)) score += 6;
    return { member, score, last: recent.lastIndexOf(member.id) };
  });

  scored.sort((a, b) => b.score - a.score || a.last - b.last);
  const relevant = scored.filter((entry) => entry.score > 0);
  return (relevant.length ? relevant : scored.slice(0, 1)).map((entry) => entry.member);
}

/**
 * Determine which employees should speak in the current group round.
 */
export async function planGroupRound(params: {
  config: GroupChatConfig;
  members: readonly EmployeeProfile[];
  userText: string;
  mentionedEmployeeIds?: readonly string[];
  recentTranscript: string;
  round: number;
  maxRounds: number;
  alreadySpokenIds: readonly string[];
  participation?: GroupParticipationHistory;
  remainingTurns?: number;
  llmRouter?: LightweightRouterFn;
}): Promise<GroupRoundPlan> {
  const {
    config,
    members,
    userText,
    mentionedEmployeeIds = [],
    recentTranscript,
    round,
    maxRounds,
    alreadySpokenIds,
    participation = { recent: [], previous: [] },
    remainingTurns = config.maxTurns ?? DEFAULT_GROUP_MAX_TURNS,
    llmRouter,
  } = params;

  const warnings: string[] = [];
  const mutedSet = new Set(config.mutedIds ?? []);
  const byId = new Map(members.map((m) => [m.id, m]));
  const activeMembers = members.filter((m) => !mutedSet.has(m.id));

  const finish = (
    speakers: EmployeeProfile[], routeKind: GroupRouteKind, reason: string,
    instruction?: string, notice?: GroupRunState["notice"],
  ): GroupRoundPlan => ({
    speakers, routeKind, reason, instruction, notice, warnings,
    parallel: speakers.length > 1, doneAfterRound: true,
  });
  if (!activeMembers.length) return finish([], "router", "No active members", undefined, "noTargets");

  if (round === 1) {
    // Explicit addressing is independent of collaboration mode and never falls through.
    if (hasGroupBroadcastMention(userText)) {
      return finish(activeMembers, "broadcast", "@all", "请从你的角度独立、简短地回应，不代替其他成员发言。");
    }
    const { ids: parsedIds, unresolved } = resolveGroupMentions(userText, members);
    const ids = new Set([...mentionedEmployeeIds, ...parsedIds]);
    if (ids.size || unresolved) {
      const targeted: EmployeeProfile[] = [];
      for (const id of ids) {
        const member = byId.get(id);
        if (member && !mutedSet.has(id)) targeted.push(member);
      }
      const notice = !targeted.length ? "noTargets"
        : unresolved || targeted.length < ids.size ? "skippedTargets" : undefined;
      return finish(targeted, "mention", targeted.map((m) => `@${m.displayName}`).join(" "), undefined, notice);
    }
    if (config.mode === "discuss") {
      if (config.replyPolicy === "mentions") {
        return finish([], "mention", "Mention required", undefined, "mentionRequired");
      }
      const intent = discussionIntent(userText);
      if (intent === "others") {
        const others = activeMembers.filter((m) => !participation.previous.includes(m.id));
        return finish(others, "router", others.map((m) => `@${m.displayName}`).join(" "), "请结合上次讨论补充新的视角，避免复述。",
          others.length ? undefined : "allSpoken");
      }
      if (intent === "greeting" || intent === "poll" || config.replyPolicy === "everyone") {
        const instruction = intent === "greeting"
          ? "用一句话以自己的身份自然问候，别替其他成员回答，无需总结。"
          : "只从自己的专业视角独立回应，不要替其他成员发言。";
        return finish(activeMembers, "broadcast", "@all", instruction);
      }
      if (intent === "thanks") {
        const last = participation.previous.at(-1);
        const speaker = activeMembers.find((m) => m.id === last) ?? activeMembers[0];
        return finish([speaker], "router", speaker.displayName, "一句话简短回应，不展开新话题。");
      }
    }
  }

  // Mode: parallel (Round 1 up to 3 parallel proposals -> Round 2 leader synthesis)
  if (config.mode === "parallel") {
    if (round === 1) {
      const batch = activeMembers.slice(0, MAX_GROUP_PARALLEL_SPEAKERS);
      return {
        speakers: batch,
        parallel: batch.length > 1,
        routeKind: "parallel",
        reason: `并行方案模式：${batch.map((m) => m.displayName).join("、")} 独立输出方案`,
        doneAfterRound: maxRounds < 2 || batch.length < 2,
        instruction: "请从你的专业视角独立给出完整、可落地的建议方案，无需迎合其他同事。",
        warnings,
      };
    }
    if (round === 2) {
      const leader = pickLeader(config, activeMembers);
      if (leader) {
        return {
          speakers: [leader],
          parallel: false,
          routeKind: "summary",
          reason: `由主理人 ${leader.displayName} 汇总并行方案并给出收敛结论`,
          doneAfterRound: true,
          instruction: "请综合各位同事刚才的独立方案，提炼共识、指出分歧，并给出最终推荐落地决策。",
          warnings,
        };
      }
    }
    return { speakers: [], parallel: false, routeKind: "summary", reason: "并行讨论已完成", doneAfterRound: true, warnings };
  }

  // Mode: handoff (sequential pipeline in member order)
  if (config.mode === "handoff") {
    const next = activeMembers[round - 1];
    if (!next) {
      return { speakers: [], parallel: false, routeKind: "handoff", reason: "接力流程已完成", doneAfterRound: true, warnings };
    }
    const isLast = round >= Math.min(activeMembers.length, maxRounds);
    return {
      speakers: [next],
      parallel: false,
      routeKind: "handoff",
      reason: `接力协作第 ${round} 棒：${next.displayName}（${next.role}）`,
      doneAfterRound: isLast,
      instruction:
        round === 1
          ? "你是接力协作第一棒，请先拆解核心目标并产出结构化基础结论供后续同事承接。"
          : "请承接前序同事的产出，从你的专业职责继续深化、补充或落地，避免重复前文。",
      warnings,
    };
  }

  // Mode: debate (Round 1 proposer -> Round 2 critic -> Round 3 leader synthesis)
  if (config.mode === "debate") {
    const leader = pickLeader(config, activeMembers) ?? activeMembers[0];
    const peers = activeMembers.filter((m) => m.id !== leader.id);
    if (round === 1) {
      const proposer = peers[0] ?? leader;
      return {
        speakers: [proposer],
        parallel: false,
        routeKind: "debate",
        reason: `辩论评审 · 提案方 ${proposer.displayName} 陈述方案`,
        doneAfterRound: maxRounds < 2 || activeMembers.length < 2,
        instruction: "请作为提案方提出明确立场与可行方案，并列明核心依据。",
        warnings,
      };
    }
    if (round === 2) {
      const critic = peers[1] ?? (peers[0] && peers[0].id !== leader.id ? leader : activeMembers[1]);
      if (critic) {
        return {
          speakers: [critic],
          parallel: false,
          routeKind: "debate",
          reason: `辩论评审 · 评审方 ${critic.displayName} 质疑风险与盲区`,
          doneAfterRound: maxRounds < 3,
          instruction: "请作为红队评审，尖锐但建设性地指出前序方案的风险、成本、边界漏洞或替代路径。",
          warnings,
        };
      }
    }
    if (round === 3) {
      return {
        speakers: [leader],
        parallel: false,
        routeKind: "summary",
        reason: `辩论评审 · 主理人 ${leader.displayName} 裁决并收口`,
        doneAfterRound: true,
        instruction: "请综合提案与反方评审意见，做出明确取舍并给出最终行动项。",
        warnings,
      };
    }
    return { speakers: [], parallel: false, routeKind: "summary", reason: "辩论评审已完成", doneAfterRound: true, warnings };
  }

  const intent = discussionIntent(userText);
  const last = alreadySpokenIds.at(-1);
  const available = activeMembers.filter((m) => m.id !== last);
  const fresh = available.filter((m) => !alreadySpokenIds.includes(m.id));
  const followUp = "承接已有讨论，提出有依据的新观点或补充，避免重复。";
  if (round > 1 && !available.length) return finish([], "router", "Discussion complete");

  if (llmRouter) {
    const routed = await llmRouter({
      userText, recentTranscript, activeMembers: available, alreadySpokenIds,
      recentSpeakerIds: participation.recent, remainingTurns, round, maxRounds, topic: config.topic,
    }).catch(() => null);
    if (routed) {
      if (routed.summarize && new Set(alreadySpokenIds).size >= 2) {
        const leader = pickLeader(config, activeMembers);
        if (leader) return finish([leader], "summary", leader.displayName, "请简洁总结共识、分歧和下一步，不再引入新话题。");
      }
      if (round > 1 && routed.done && !routed.nextSpeakers.length) {
        return finish([], "router", "Discussion complete");
      }
      const picked = Array.from(new Set(routed.nextSpeakers))
        .map((id) => available.find((m) => m.id === id))
        .filter((m): m is EmployeeProfile => Boolean(m))
        .sort((a, b) => Number(alreadySpokenIds.includes(a.id)) - Number(alreadySpokenIds.includes(b.id)));
      if (picked.length) {
        return {
          speakers: picked, parallel: picked.length > 1, routeKind: "router",
          reason: routed.reason || picked.map((m) => m.displayName).join("、"),
          doneAfterRound: routed.done === true || round >= maxRounds || activeMembers.length === 1,
          instruction: round > 1 ? followUp : undefined, warnings,
        };
      }
    }
  }

  // A failed supervisor must not create an unbounded loop or starve later members.
  if (intent === "discussion" && fresh.length) {
    const ordered = heuristicPickSpeakers(userText, fresh, participation.recent);
    const speakers = round === maxRounds ? fresh : ordered.slice(0, 1);
    return {
      ...finish(speakers, "router", speakers.map((m) => m.displayName).join("、"), followUp),
      doneAfterRound: speakers.length === fresh.length,
    };
  }
  if (round > 1) return finish([], "router", "Discussion complete");
  const picked = heuristicPickSpeakers(userText, activeMembers, participation.recent);
  return finish(picked, "router", picked.map((m) => m.displayName).join("、"));
}

export function parseRouterJsonResponse(rawText: string): LightweightRouterOutput | null {
  const trimmed = rawText.trim();
  const match = trimmed.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]) as Record<string, unknown>;
    const nextSpeakers = Array.isArray(parsed.nextSpeakers)
      ? parsed.nextSpeakers.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : [];
    const reason = typeof parsed.reason === "string" ? parsed.reason.trim().slice(0, 160) : undefined;
    return { nextSpeakers: nextSpeakers.map((id) => id.trim()), reason,
      done: parsed.done === true, summarize: parsed.summarize === true };
  } catch {
    return null;
  }
}
