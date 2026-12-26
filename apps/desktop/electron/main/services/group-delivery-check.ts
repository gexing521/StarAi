import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { GroupTask, UiMessage } from "@pi-desktop/shared";
import { validOutput } from "./group-plan-validation.ts";
import type { GroupToolRun } from "./group-tools.ts";

const preview = /(?:样片|樣片|样段|预览|預覽|草稿|试片|試片|preview|draft|sample|rough.cut)/iu;
const final = /(?:最终|最終|成片|正式版|交付版|完整版|final|master)/iu;
const video = /(?:视频|影片|短片|成片|短剧|漫剧|動畫|动画|\b(?:mv|video|movie)\b)(?!\s*(?:的)?(?:脚本|文案|分镜|方案|计划|提示词|大纲|剪辑教程|script\b|storyboard\b|plan\b|prompt\b))/iu;
const fileType = /(?:^|[^a-z0-9])(mp4|mov|webm|pdf|docx|xlsx|pptx|csv|zip|png|jpg|jpeg|wav|mp3|html|svg)(?![a-z0-9])/iu;

/** Prefer an explicit conversion destination, then the file being created.
 * A later source format or an embedded drawing is not a second output. */
function requestedFormat(target: string) {
  const request = /(?:创建|建立|新建|撰写|编写|写个|写一个|写一份|制作|製作|生成|做个|做一个|输出|交付|导出|導出|直到完成|保存为|转成|转换为|轉成|轉換為|\b(?:create|make|build|write|implement|deliver|generate|export|render|produce|save as|convert\b[^，。;；\n]{0,36}?\bto)\b)([^，。;；\n]{0,32}?)(html|svg|mp4|mov|webm|pdf|docx|xlsx|pptx|csv|zip|png|jpg|jpeg|wav|mp3)(?![a-z0-9]|\s*(?:的)?(?:同级|所在))/iu.exec(target);
  if (!request || /(?:基于|參考|参考|根据|\b(?:from|based on|out of)\b)/iu.test(request[1])) return;
  const format = request[2].toLowerCase();
  if (format === "svg" && /(?:内嵌|嵌入|包含|inline|embedded).{0,12}svg.{0,14}html/iu.test(target)) return "html";
  return format;
}

/** A narrow delivery gate, not a new permission. Analysis, plans and preview-only requests remain distinct. */
export function deliveryRequirement(goal: string) {
  const markupAdvice = /(?:html|svg)/iu.test(goal) &&
    /(?:如何|怎么|怎麼|讲解|解释|解釋|不要创建|只(?:要|需|输出|貼出|提供).{0,18}(?:代码|代碼)|\b(?:how to|how do I|explain|code only|no files?)\b)/iu.test(goal);
  const onlyAdvice = markupAdvice || /(?:只读|只讀|唯读|唯讀|(?:仅|只)(?:需|要|做|提供|写|出|想让你)?(?:分析|方案|建议|计划|规划|检查|复核|评审|审核)|(?:禁止|不要|不用|不得|无需)(?:实际)?(?:制作|执行|写入|渲染|生成|导出)|\b(?:read.only|plan only|review only|do not (?:build|implement|execute|render|export|produce|write))\b)/iu.test(goal);
  const work = !onlyAdvice && /(?:制作|製作|开始执行|执行任务|直接生成|生成(?:一段|一个)?(?:视频|影片|短片|动画|MV)|直到完成|渲染|导出|導出|交付(?:一个|一份|最终|成片|\s*[a-z0-9]+文件)|\b(?:implement|render|export|build|produce|deliver)\b)/iu.test(goal);
  // A placement instruction such as "save next to the MP3" describes an input, not an output format.
  const target = goal.replace(/(?:放在|保存到|存到|存放于|next to|alongside)[^，。;；\n]{0,64}/giu, "");
  const type = onlyAdvice ? undefined : requestedFormat(target);
  const finalVideo = type !== "html" && type !== "svg" && (work || !!type) &&
    (video.test(goal) || !!type?.match(/^(?:mp4|mov|webm)$/u)) && (!preview.test(goal) || final.test(goal));
  return { work: work || !!type, type, finalVideo };
}

/** Routing removes attachments. Do not infer a format from an input filename. */
export function needsArtifact(goal: string) {
  const { work, type, finalVideo } = deliveryRequirement(goal);
  if (type || finalVideo) return true;
  return work && /(?:导出|導出|渲染|(?:提示词|参考图|素材|附件|样图|模板|参考文件)[^。；\n]{0,40}(?:制作|製作)(?=\s|[，。；！]|$)|\b(?:export|render|produce a file|(?:build|implement) (?:an? |the )?(?:app|application|website|project|script|package|binary))\b)/iu.test(goal);
}

export function coversDelivery(tasks: readonly GroupTask[], goal: string) {
  const { type, finalVideo } = deliveryRequirement(goal);
  if (!type && !finalVideo) return !needsArtifact(goal) || tasks.some(t => t.kind !== "review" && t.outputs.length);
  return tasks.some(t => {
    if (t.kind === "review") return false;
    if (finalVideo && preview.test(t.title) && !final.test(t.title)) return false;
    if (t.outputs.some(p => (!finalVideo || !preview.test(p)) && (type ? p.toLowerCase().endsWith(`.${type}`) : /\.(mp4|mov|webm|mkv)$/iu.test(p)))) return true;
    if (t.outputs.length) return false;
    return /(?:交付|导出|導出|制作|製作|生成|渲染|\b(?:deliver|produce|export|render)\b)/iu.test(t.title) &&
      (finalVideo ? video.test(t.title) || final.test(t.title) || /mp4/iu.test(t.title) : fileType.exec(t.title)?.[1].toLowerCase() === type);
  });
}

/** Never probe a path copied from prose. Check a declared workspace file or a successful local tool receipt. */
export async function verifiedDelivery(goal: string, replies: readonly UiMessage[], tasks: readonly GroupTask[] | undefined,
  project: string | undefined, tools?: GroupToolRun) {
  const { type, finalVideo } = deliveryRequirement(goal);
  if (!needsArtifact(goal)) return true;
  const claims = replies.filter(r => r.status === "complete" && !r.routeMeta?.brief && !r.routeMeta?.returnReview && r.routeMeta?.kind !== "summary");
  const paths = new Set((tasks ?? []).flatMap(t => t.status === "done" && !t.note && t.kind !== "review" ? t.outputs : []));
  for (const receipt of tools?.snapshot?.().receipts ?? []) {
    try {
      const item = JSON.parse(receipt);
      if (item?.ok === true && Array.isArray(item.paths) && claims.some(r => r.senderEmployeeId === item.employee)) {
        for (const p of item.paths) if (typeof p === "string" && p.length <= 1024) paths.add(p);
      }
    } catch { /* Older receipts without structured evidence do not prove delivery. */ }
  }
  for (const path of paths) {
    if (type ? !path.toLowerCase().endsWith(`.${type}`) : finalVideo && !/\.(mp4|mov|webm|mkv)$/iu.test(path)) continue;
    if (finalVideo && preview.test(path.split(/[/\\]/u).at(-1) ?? "")) continue;
    if (!project || !validOutput(isAbsolute(path) ? relative(project, path) : path)) continue;
    try {
      const [root, target] = await Promise.all([realpath(project), realpath(resolve(project, path))]);
      const local = relative(root, target);
      if (local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) continue;
      const file = await stat(target);
      if (file.isFile() && file.size > 0) return true;
    } catch { /* Deleted, missing or inaccessible is not verified. */ }
  }
  return false;
}
