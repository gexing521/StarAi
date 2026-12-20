import {
  DEFAULT_GROUP_MAX_TURNS,
  groupHandoffTail,
  usesContinuousHandoff,
  resolveGroupMentions,
  hasGroupBroadcastMention,
  type EmployeeProfile,
  type GroupChatConfig,
  type GroupRouteKind,
  type GroupRunState,
  type UiMessage,
} from "@pi-desktop/shared";
import { discussionIntent, type GroupParticipationHistory } from "./group-discussion.ts";
import { planCoordination, type GroupCoordination } from "./group-coordination.ts";
import { employeeScope, requestedDiscipline } from "./employee-scope.ts";
import { directedHandoff, nextHandoff } from "./group-handoff.ts";

export type GroupRoundPlan = {
  speakers: EmployeeProfile[];
  parallel: boolean;
  routeKind: GroupRouteKind;
  brief?: boolean;
  directed?: boolean;
  doneAfterRound: boolean;
  instruction?: string;
  allowHandoff?: boolean;
  notice?: GroupRunState["notice"];
  /** The supervisor's own short explanation, shown as data only. */
  reason?: string;
  /** Members this request still means to hear, when not the whole group or just this round's speakers. */
  intendedIds?: string[];
  /** Per-speaker instructions that replace `instruction`, such as each owner's board task. */
  instructions?: Record<string, string>;
  /** Board reviews are per-speaker: a parallel peer may still own production work. */
  reviewerIds?: string[];
  /** Rewrite a speaker's visible reply; `settled` is true once for the stored text. */
  replyText?: (text: string, settled: boolean) => string;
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
  done?: boolean;
  summarize?: boolean;
  reason?: string;
};

export type LightweightRouterFn = (input: LightweightRouterInput) => Promise<LightweightRouterOutput | null>;

/** Only a deliberate final handoff line can invite a fresh, unmuted peer. */
export function employeeHandoff(
  replies: readonly (UiMessage | null)[], members: readonly EmployeeProfile[],
  config: GroupChatConfig, spoken: readonly string[],
  requireVerb = false,
): string[] | undefined {
  let requested = false;
  const targets = new Set<string>();
  for (const reply of replies) {
    if (reply?.status !== "complete") continue;
    const tail = groupHandoffTail(reply.content);
    const match = /^(?:请|請|交给|交給|over to\s+)?\s*(@[^@\n]{1,120}?)\s*(?:接棒|接力|接手|请接棒|請接棒|take over|please take over)[。.!！]?$/iu.exec(tail)
      ?? (requireVerb ? null : /^(@[^@\s]{1,120})$/u.exec(tail));
    if (!match) continue;
    requested = true;
    if (hasGroupBroadcastMention(match[1])) continue;
    const handle = match[1].trim();
    const { ids, unresolved } = resolveGroupMentions(handle, members);
    const member = members.find((m) => m.id === ids[0]);
    if (!member || member.enabled === false || unresolved || ids.length !== 1 ||
        spoken.includes(member.id) || config.mutedIds?.includes(member.id)) continue;
    const aliases = [member.displayName, member.name, member.id, `{${member.id}}`];
    if (aliases.some((alias) => alias?.toLowerCase() === handle.slice(1).toLowerCase())) targets.add(member.id);
  }
  return requested ? [...targets] : undefined;
}

function heuristicPickSpeakers(userText: string, activeMembers: readonly EmployeeProfile[], recent: readonly string[]) {
  const lowered = userText.toLowerCase();
  const scored = activeMembers.map((member) => {
    let score = 0;
    const hay = `${member.displayName} ${member.role} ${member.category} ${member.description}`.toLowerCase();
    for (const token of lowered.split(/[\s,，。！？、;；:：/]+/).filter((t) => t.length >= 2)) {
      if (hay.includes(token)) score += 3;
    }
    if (/(ui|image input|视觉|设计|原型|排版|交互|配色)/i.test(lowered) && /(design|设计|体验)/i.test(hay)) score += 6;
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

function plan(
  speakers: EmployeeProfile[], routeKind: GroupRouteKind, instruction?: string,
  options?: Pick<GroupRoundPlan, "allowHandoff" | "notice" | "reason"> & { more?: boolean },
): GroupRoundPlan {
  return { speakers, routeKind, instruction, parallel: speakers.length > 1, doneAfterRound: !options?.more,
    allowHandoff: options?.allowHandoff, notice: options?.notice, ...(options?.reason ? { reason: options.reason } : {}) };
}

export async function planGroupRound(params: {
  config: GroupChatConfig;
  members: readonly EmployeeProfile[];
  userText: string;
  mentionedEmployeeIds?: readonly string[];
  coordination?: GroupCoordination | null;
  handoffIds?: readonly string[];
  recentTranscript: string;
  round: number;
  maxRounds: number;
  alreadySpokenIds: readonly string[];
  participation?: GroupParticipationHistory;
  remainingTurns?: number;
  llmRouter?: LightweightRouterFn;
  /** Close a stalled free discussion with a leader summary instead of another round. */
  closing?: boolean;
}): Promise<GroupRoundPlan> {
  const { config, members, userText, mentionedEmployeeIds = [], recentTranscript, round, maxRounds,
    alreadySpokenIds, participation = { recent: [], previous: [] }, llmRouter,
    remainingTurns = usesContinuousHandoff(config) ? Infinity : config.maxTurns ?? DEFAULT_GROUP_MAX_TURNS } = params;
  const coordination = params.coordination === undefined ? planCoordination(params) : params.coordination;
  if (coordination) return coordination.board?.plan(remainingTurns) ?? coordination.rounds[round - 1] ?? plan([], "handoff");
  const active = members.filter((m) => m.enabled !== false && !config.mutedIds?.includes(m.id));
  if (!active.length) return plan([], "router", undefined, { notice: "noTargets" });
  const leader = active.find((m) => m.id === config.leaderId) ?? active[0];
  const byRecency = (a: EmployeeProfile, b: EmployeeProfile) =>
    participation.recent.lastIndexOf(a.id) - participation.recent.lastIndexOf(b.id);
  // Keep the same ordering across every stage of this run, including after failures.
  const ordered = !usesContinuousHandoff(config) && (config.maxTurns ?? DEFAULT_GROUP_MAX_TURNS) < active.length ? [...active].sort(byRecency) : active;
  const intent = discussionIntent(userText);
  if (params.closing) {
    return plan([leader], "summary", "Summarize consensus, differences and next steps. Do not introduce new topics.",
      { notice: "repetitive" });
  }
  const mentions = resolveGroupMentions(userText, members);
  const addressed = hasGroupBroadcastMention(userText) || mentionedEmployeeIds.length > 0 ||
    mentions.ids.length > 0 || Boolean(mentions.unresolved);
  // An unaddressed task after members asked the user answers them first, in every mode.
  const askers = !addressed && intent === "task" && !(config.mode === "discuss" && config.replyPolicy === "everyone")
    ? ordered.filter((m) => participation.awaiting?.includes(m.id)) : [];
  const answered = "The user answered your question. Continue from their answer without repeating it.";
  if (round === 1) {
    if (hasGroupBroadcastMention(userText)) {
      return plan(ordered, "broadcast", "Respond briefly and independently. Do not speak for your peers.");
    }
    const ids = new Set([...mentionedEmployeeIds, ...mentions.ids]);
    if (ids.size || mentions.unresolved) {
      const targeted = [...ids].flatMap((id) => active.filter((m) => m.id === id));
      const notice = !targeted.length ? "noTargets" : mentions.unresolved || targeted.length < ids.size ? "skippedTargets" : undefined;
      return plan(targeted, "mention", undefined, { notice });
    }
    if (config.mode === "discuss" && config.replyPolicy === "mentions") {
      return plan([], "mention", undefined, { notice: "mentionRequired" });
    }
    // A handoff pipeline resumes at the asking stage below; other modes hear only whoever asked.
    if (askers.length && config.mode !== "handoff") {
      return { ...plan(askers, "router", answered, { allowHandoff: config.mode === "discuss" }),
        intendedIds: askers.map((m) => m.id) };
    }
    if (config.mode === "discuss") {
      if (intent === "others") {
        const others = ordered.filter((m) => !participation.previous.includes(m.id));
        return plan(others, "router", "Add a fresh perspective to the previous discussion.", { notice: others.length ? undefined : "allSpoken" });
      }
      if (intent === "greeting" || intent === "poll" || config.replyPolicy === "everyone") {
        return plan(ordered, "broadcast", intent === "greeting"
          ? "Greet the group naturally in one sentence as yourself. Do not summarize."
          : "Provide your own independent perspective. Do not answer for others.");
      }
      if (intent === "thanks") {
        const speaker = active.find((m) => m.id === participation.previous.at(-1)) ?? active[0];
        return plan([speaker], "router", "Acknowledge briefly without starting another topic.");
      }
    }
  }

  if (config.mode === "parallel") {
    if (round === 1) return plan(ordered, "parallel", "Propose a complete independent solution from your own perspective.",
      { more: maxRounds > 1 && ordered.length > 1 });
    return plan([leader], "summary", "Synthesize the proposals. Identify agreement, differences and the recommended next steps.");
  }
  if (config.mode === "handoff") {
    const directed = directedHandoff(ordered, userText, participation, round, params.handoffIds);
    if (directed) return directed;
    return nextHandoff({ ordered, askers, alreadySpokenIds, round });
  }
  if (config.mode === "debate") {
    const peers = active.filter((m) => m.id !== leader.id).sort(byRecency);
    if (round === 1) return plan([peers[0] ?? leader], "debate", "Propose and justify a concrete solution.",
      { more: maxRounds >= 2 && peers.length > 0 });
    if (round === 2) {
      if (peers.length === 1) return plan([leader], "debate", "Review the proposal critically and give a final recommendation.");
      return plan(peers.slice(1), "debate", "Review the proposal independently. Identify risks, costs and alternatives.", { more: maxRounds >= 3 });
    }
    return plan([leader], "summary", "Weigh the proposal and reviews, resolve tradeoffs and give next steps.");
  }

  const available = active.filter((m) => m.id !== alreadySpokenIds.at(-1));
  const fresh = available.filter((m) => !alreadySpokenIds.includes(m.id));
  const followUp = "Build on the discussion with a new, supported contribution. Do not repeat earlier points.";
  if (params.handoffIds?.length) {
    return plan(fresh.filter((m) => params.handoffIds?.includes(m.id)), "handoff", followUp, { allowHandoff: true });
  }
  if (!available.length) return plan([], "router");
  if (round === 1 && intent === "task" && config.replyPolicy !== "everyone") {
    const required = requestedDiscipline(userText);
    const specialist = required && [...available].sort(byRecency).find(m => employeeScope(m)[required]);
    if (specialist) return plan([specialist], "router", undefined, { allowHandoff: true });
  }
  if (llmRouter) {
    const routed = await llmRouter({ userText, recentTranscript, activeMembers: available, alreadySpokenIds,
      recentSpeakerIds: participation.recent, remainingTurns, round, maxRounds, topic: config.topic }).catch(() => null);
    if (routed) {
      if (routed.summarize && new Set(alreadySpokenIds).size >= 2) {
        // Summarizing is not a repeated turn: the leader closes even right after its own reply.
        return plan([leader], "summary", "Summarize consensus, differences and next steps. Do not introduce new topics.",
          { reason: routed.reason });
      }
      if (round > 1 && routed.done && !routed.nextSpeakers.length) return plan([], "router");
      const picked = [...new Set(routed.nextSpeakers)].flatMap((id) => available.filter((m) => m.id === id))
        .sort((a, b) => Number(alreadySpokenIds.includes(a.id)) - Number(alreadySpokenIds.includes(b.id)));
      if (picked.length) return plan(picked, "router", round > 1 ? followUp : undefined,
        { more: !routed.done && round < maxRounds && active.length > 1, allowHandoff: true, reason: routed.reason });
    }
  }
  if (intent === "discussion" && fresh.length) {
    const speakers = round === maxRounds ? fresh : heuristicPickSpeakers(userText, fresh, participation.recent).slice(0, 1);
    return plan(speakers, "router", followUp, { more: speakers.length < fresh.length, allowHandoff: true });
  }
  if (round > 1) return plan([], "router");
  return plan(heuristicPickSpeakers(userText, active, participation.recent), "router", undefined, { allowHandoff: true });
}

export const GROUP_ROUTE_REASON_LIMIT = 120;

/** Router replies are short; bound the scan so a runaway reply cannot cost quadratic time. */
const ROUTER_TEXT_LIMIT = 8000;

/** Each balanced `{…}` span in order, ignoring braces inside JSON strings. */
function balancedObjects(text: string): string[] {
  const spans: string[] = [];
  for (let start = text.indexOf("{"); start !== -1; start = text.indexOf("{", start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === "\"") inString = false;
      } else if (ch === "\"") inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) {
        spans.push(text.slice(start, i + 1));
        break;
      }
    }
  }
  return spans;
}

/** The first routing decision in the reply, tolerating prose, fences or braces around it. */
export function extractFirstJsonObject(
  rawText: string,
  predicate: (parsed: Record<string, unknown>) => boolean,
  maxChars = ROUTER_TEXT_LIMIT,
): Record<string, unknown> | null {
  for (const span of balancedObjects(rawText.trim().slice(0, maxChars))) {
    try {
      const parsed: unknown = JSON.parse(span);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && predicate(parsed as Record<string, unknown>)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Not valid JSON; try the next balanced span.
    }
  }
  return null;
}

function routerDecision(rawText: string): Record<string, unknown> | null {
  return extractFirstJsonObject(
    rawText,
    parsed => ["nextSpeakers", "done", "summarize"].some((key) => Object.hasOwn(parsed, key)),
  );
}

export function parseRouterJsonResponse(rawText: string, handoff = false): LightweightRouterOutput | null {
  const parsed = routerDecision(rawText);
  if (!parsed) return null;
  // Never interpret a malformed list as an instruction to end a pipeline.
  if (handoff && (!Array.isArray(parsed.nextSpeakers) || parsed.nextSpeakers.length > 1 ||
      parsed.nextSpeakers.some(id => typeof id !== "string" || !id.trim()) || typeof parsed.done !== "boolean" ||
      (parsed.summarize !== undefined && parsed.summarize !== false))) return null;
  const nextSpeakers = Array.isArray(parsed.nextSpeakers)
    ? parsed.nextSpeakers.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
  const reason = typeof parsed.reason === "string"
    ? parsed.reason.replace(/[\u0000-\u001f\u007f\s]+/gu, " ").trim().slice(0, GROUP_ROUTE_REASON_LIMIT)
    : "";
  return {
    nextSpeakers: nextSpeakers.map((id) => id.trim()), done: parsed.done === true, summarize: parsed.summarize === true,
    ...(reason ? { reason } : {}),
  };
}
