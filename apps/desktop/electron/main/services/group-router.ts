import {
  MAX_GROUP_PARALLEL_SPEAKERS,
  extractGroupMentions,
  type EmployeeProfile,
  type GroupChatConfig,
  type GroupRouteKind,
} from "@pi-desktop/shared";

export type GroupRoundPlan = {
  speakers: EmployeeProfile[];
  parallel: boolean;
  routeKind: GroupRouteKind;
  reason: string;
  doneAfterRound: boolean;
  instruction?: string;
  warnings: string[];
};

export type LightweightRouterInput = {
  userText: string;
  recentTranscript: string;
  activeMembers: readonly EmployeeProfile[];
  alreadySpokenIds: readonly string[];
  round: number;
  maxRounds: number;
  topic?: string;
};

export type LightweightRouterOutput = {
  nextSpeakers: string[];
  reason?: string;
  done?: boolean;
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
  alreadySpokenIds: readonly string[],
): EmployeeProfile[] {
  const lowered = userText.toLowerCase();
  const spoken = new Set(alreadySpokenIds);
  const candidates = activeMembers.filter((m) => !spoken.has(m.id));
  const pool = candidates.length > 0 ? candidates : [...activeMembers];

  const scored = pool.map((member, index) => {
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
    return { member, score, index };
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, Math.min(2, scored.length)).map((s) => s.member);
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
    llmRouter,
  } = params;

  const warnings: string[] = [];
  const mutedSet = new Set(config.mutedIds ?? []);
  const byId = new Map(members.map((m) => [m.id, m]));
  const activeMembers = members.filter((m) => !mutedSet.has(m.id));

  if (activeMembers.length === 0) {
    return {
      speakers: [],
      parallel: false,
      routeKind: "router",
      reason: "群内所有成员均已被静音",
      doneAfterRound: true,
      warnings: ["群内所有成员当前均已静音，请先取消至少一位成员的静音状态。"],
    };
  }

  // Round 1: Explicit @mentions always bypass the router!
  if (round === 1) {
    const parsedIds = extractGroupMentions(userText, members);
    const mergedMentionIds = Array.from(new Set([...mentionedEmployeeIds, ...parsedIds]));
    if (mergedMentionIds.length > 0) {
      const targeted: EmployeeProfile[] = [];
      for (const id of mergedMentionIds) {
        const emp = byId.get(id);
        if (!emp) continue;
        if (mutedSet.has(emp.id)) {
          warnings.push(`${emp.displayName} 当前已静音，本次未安排发言。`);
          continue;
        }
        targeted.push(emp);
      }
      if (targeted.length > 0) {
        const capped = targeted.slice(0, MAX_GROUP_PARALLEL_SPEAKERS);
        return {
          speakers: capped,
          parallel: capped.length > 1,
          routeKind: "mention",
          reason: `直接 @点名 ${capped.map((m) => m.displayName).join("、")}`,
          doneAfterRound: true,
          warnings,
        };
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

  // Mode: discuss (lightweight LLM router with deterministic heuristic fallback)
  if (llmRouter) {
    try {
      const routed = await llmRouter({
        userText,
        recentTranscript,
        activeMembers,
        alreadySpokenIds,
        round,
        maxRounds,
        topic: config.topic,
      });
      if (routed) {
        if (routed.done && round > 1 && (!routed.nextSpeakers || routed.nextSpeakers.length === 0)) {
          return {
            speakers: [],
            parallel: false,
            routeKind: "router",
            reason: routed.reason || "讨论已收敛",
            doneAfterRound: true,
            warnings,
          };
        }
        const picked = (routed.nextSpeakers ?? [])
          .map((id) => activeMembers.find((m) => m.id === id))
          .filter((m): m is EmployeeProfile => Boolean(m))
          .slice(0, MAX_GROUP_PARALLEL_SPEAKERS);
        if (picked.length > 0) {
          return {
            speakers: picked,
            parallel: picked.length > 1,
            routeKind: "router",
            reason: routed.reason || `智能路由分配给 ${picked.map((m) => m.displayName).join("、")}`,
            doneAfterRound: routed.done === true || round >= maxRounds,
            warnings,
          };
        }
      }
    } catch {
      // Fall through to deterministic heuristic below.
    }
  }

  // Fallback for discuss mode: Round 1 picks up to 2 most relevant members; stop cleanly if done.
  if (round === 1) {
    const picked = heuristicPickSpeakers(userText, activeMembers, alreadySpokenIds);
    return {
      speakers: picked,
      parallel: picked.length > 1,
      routeKind: "router",
      reason: `智能匹配 ${picked.map((m) => m.displayName).join("、")} 参与回复`,
      doneAfterRound: true,
      warnings,
    };
  }
  return {
    speakers: [],
    parallel: false,
    routeKind: "router",
    reason: "自由讨论已完成",
    doneAfterRound: true,
    warnings,
  };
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
    const reason = typeof parsed.reason === "string" ? parsed.reason.trim() : undefined;
    const done = parsed.done === true;
    return { nextSpeakers, reason, done };
  } catch {
    return null;
  }
}
