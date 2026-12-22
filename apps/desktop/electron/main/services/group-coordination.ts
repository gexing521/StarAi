import {
  DEFAULT_GROUP_MAX_TURNS, MAX_GROUP_TASKS, clampGroupMaxRounds, hasGroupBroadcastMention, resolveGroupMentions, usesContinuousHandoff,
  type EmployeeProfile, type GroupChatConfig, type GroupTask,
} from "@pi-desktop/shared";
import type { GroupRoundPlan } from "./group-router.ts";
import { GroupTaskBoard, parseTaskPlan, renderTaskPlan, stripTaskPlan } from "./group-task-board.ts";

// Fold only the instruction, never names or the actual user message.
const variants: Record<string, string> = {
  請: "请", 煩: "烦", 來: "来", 負: "负", 責: "责", 統: "统", 籌: "筹", 調: "调", 協: "协",
  團: "团", 隊: "队", 組: "组", 員: "员", 們: "们", 織: "织", 帶: "带", 領: "领", 揮: "挥",
  給: "给", 僅: "仅", 讓: "让", 個: "个", 單: "单", 獨: "独", 無: "无", 別: "别", 參: "参",
  與: "与", 麼: "么", 義: "义", 執: "执", 發: "发", 覆: "复", 說: "说", 這: "这", 計: "计", 畫: "划",
  轉: "转", 處: "处",
};

function foldInstruction(text: string) {
  return text.replace(/\p{Script=Han}/gu, char => variants[char] ?? char);
}

/** Neither a coordinator request nor a peer suggestion can widen an explicit audience. */
export function restrictsDispatch(text: string): boolean {
  const body = foldInstruction(text);
  return /(?:只|仅)(?:需要?|要|让|限|由|有)?\s*(?:你|@)|你(?:自己|单独|一个人)|(?:只|仅)(?:给|要|做|出|写).{0,8}(?:计划|方案|建议)/u.test(body)
    || /(?:只|仅)[^，。！？\n]{1,18}(?:处理|参与|回答|回复|发言)|(?:单独|独自|独立)(?:处理|回答|回复|完成)/u.test(body)
    || /(?:不|无需|别|勿|禁止).{0,10}(?:其他|别人|团队|大家|同事|员工|分工|调度|安排|接力|接棒|转交|转给|交接|委派|参与|执行|叫人|派人|发言|回复|回答)/su.test(body)
    || /\b(?:only you|alone|by yourself|no one else|no handoffs?|no delegation)\b|\bonly\s+@|@\S+\s+only\b/iu.test(body)
    || /\b(?:do not|don['’]t|never) (?:delegate|involve|ask|invite|dispatch|hand (?:it |this )?off|pass (?:it |this )?on)\b/iu.test(body);
}

function requestsCoordination(text: string, lead: EmployeeProfile): boolean {
  const first = text.trimStart().replace(/^(?:请|請|麻烦|麻煩|please)\s*/iu, "");
  const handle = [lead.displayName, lead.name, lead.id, `{${lead.id}}`]
    .filter(Boolean).sort((a, b) => b.length - a.length)
    .find(name => first.slice(0, name.length + 1).toLowerCase() === `@${name.toLowerCase()}`);
  if (!handle) return false;
  const body = foldInstruction(first.slice(handle.length + 1).replace(/^[\s,，:：、]+/u, ""));
  const command = body.replace(/^(?:请|麻烦)?\s*(?:由?你来?\s*)?(?:负责\s*)?/u, "");
  const direct = /^统筹(?:调度|协调|安排|分工)?(?=$|[\s吧下，,。！!：:]|一下|大家|团队|全组|其他|整个|完成|这次)/u.test(command)
    || /^(?:调度|安排|组织|协调|带领|指挥|分配给)(?:一下)?(?:大家|团队|全组|其他人|其他成员|其他员工|各位|全员)/u.test(command)
    || /^(?:please\s+)?(?:coordinate|lead|organize|manage)\s+(?:the |our )?(?:team|crew|group|other members)\b/iu.test(body);
  return direct && !restrictsDispatch(body) &&
    !/[?？]|什么意思|是什么|含义|的意思|怎么理解|怎么翻译|如何理解|\b(?:means?|meaning|definition)\b/iu.test(body);
}

type CoordinationInput = {
  config: GroupChatConfig;
  members: readonly EmployeeProfile[];
  userText: string;
  mentionedEmployeeIds?: readonly string[];
  /** A stopped board of this request, so a continuation resumes its tasks. */
  tasks?: readonly GroupTask[];
};

export type GroupCoordination = {
  roster: EmployeeProfile[];
  rounds: GroupRoundPlan[];
  /** Set once the coordinator's reply carries a valid task plan; it then schedules every later round. */
  board?: GroupTaskBoard | null;
  /** Only a board inferred from an ordinary handoff needs its lead across Continue. */
  supervisedLeadId?: string;
};

const TASK_PLAN_INSTRUCTION = [
  "Then add one task plan as a fenced ```group-tasks block holding a JSON array, for example",
  '[{"id":"t1","title":"Storyboard","assignee":"<member id>","dependsOn":[],"outputs":["shots.md"]}].',
  `Assign production only to other qualified members. For an internal review of prior work, you may assign yourself kind:"review" with non-empty dependsOn and outputs:[]. Report missing expertise. Use roster ids, at most ${MAX_GROUP_TASKS} tasks. Declare dependsOn only where a task needs another task's result,`,
  "and outputs only for files that must exist, relative to the project. Independent tasks run in parallel; a task waits until its inputs are done",
  "and their outputs exist, and a failed input blocks it. Omit the block when the request needs no task breakdown.",
].join(" ");

/** Snapshot a bounded schedule for this send only. Keep the original peer order. */
export function planCoordination({ config, members, userText, mentionedEmployeeIds = [], tasks }: CoordinationInput): GroupCoordination | null {
  if (config.replyPolicy === "mentions" || !userText.includes("@") || hasGroupBroadcastMention(userText)) return null;
  const { ids, unresolved } = resolveGroupMentions(userText, members);
  if (unresolved || ids.length !== 1 || mentionedEmployeeIds.some(id => id !== ids[0])) return null;
  const active = members.filter(m => m.enabled !== false && !config.mutedIds?.includes(m.id));
  const lead = active.find(m => m.id === ids[0]);
  if (!lead || active.length < 2 || !requestsCoordination(userText, lead)) return null;

  const limit = config.mode === "handoff" ? active.length + 1 : clampGroupMaxRounds(config.maxRounds);
  if (limit < 2) return null;
  const peers = active.filter(m => m !== lead);
  const maxTurns = usesContinuousHandoff(config) ? Infinity : config.maxTurns ?? DEFAULT_GROUP_MAX_TURNS;
  const review = limit >= 3 && maxTurns > active.length;
  const stages = Math.min(peers.length, limit - 1 - Number(review));
  const coordination: GroupCoordination = { roster: [lead, ...peers], rounds: [],
    board: tasks?.length ? GroupTaskBoard.restore(tasks, lead, active) : null };
  // The coordinator's stored brief shows its plan as a readable list; a valid plan takes over scheduling.
  const adoptPlan = (text: string, settled: boolean): string => {
    if (!settled) return stripTaskPlan(text);
    const planned = parseTaskPlan(text, active, lead.id);
    if (!planned) return stripTaskPlan(text) || text;
    coordination.board = new GroupTaskBoard(planned, lead, active);
    return renderTaskPlan(text, planned, active);
  };
  coordination.rounds.push({
    speakers: [lead], routeKind: "handoff", brief: true, parallel: false, doneAfterRound: false,
    instruction: maxTurns === 1
      ? "Only your turn fits the speaker budget. Provide a brief without promising that peers will respond."
      : `You are the requested coordinator. Define the goal and assign concrete contributions to the listed peers. They are scheduled automatically. Identify missing inputs without pretending to have accessed them. ${TASK_PLAN_INSTRUCTION}`,
    ...(maxTurns > 1 ? { replyText: adoptPlan } : {}),
  });
  // In a round-limited discussion, adjacent peers work from the same snapshot.
  for (let i = 0; i < stages; i++) {
    const speakers = peers.slice(Math.floor(i * peers.length / stages), Math.floor((i + 1) * peers.length / stages));
    coordination.rounds.push({
      speakers, routeKind: "handoff", parallel: speakers.length > 1, doneAfterRound: !review && i === stages - 1,
      instruction: "Follow the coordinator's brief and build on actual earlier replies. Deliver your own concrete part now, with assumptions, blockers and what the next specialist needs.",
    });
  }
  if (review) coordination.rounds.push({
    speakers: [lead], routeKind: "summary", parallel: false, doneAfterRound: true,
    instruction: "As coordinator, reconcile actual contributions against the requested deliverable. Separate completed work from blockers. Never claim a file was created or saved without evidence. Use available tools to verify it before declaring completion.",
  });
  return coordination;
}
