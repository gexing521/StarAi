/**
 * Adapted from Valen-Team/open-skydive src/{local,fast,session}.mjs, Apache-2.0,
 * 803652aff4b231e18d2056546c87d454b7727094. See the bundled Open Skydive NOTICE.
 * StarAI narrows the grammar to navigation, binds targets to its own inspection
 * and splits find-and-type at a new observation instead of typing blindly.
 */
import type { LoopAnswer, ModelAction } from "./answer.js";
import { isOcrNode, matchesFrame, matchesScope, matchingLabels } from "./open-skydive.js";
import type { Observation } from "./prompt.js";

type LocalPlan = { answer: LoopAnswer; findText?: string };

// These are commands for the granted application, not global StarAI bindings.
// In particular Cmd+Tab on macOS would switch applications, not tabs.
const shortcuts: readonly [RegExp, string][] = [
  [/^(?:new tab|open a new tab|(?:新建(?:一个)?|打开(?:一个)?新)标签页)$/i, "primary+t"],
  [/^(?:(?:go to (?:the )?)?next tab|(?:切换到)?下一个标签页)$/i, "ctrl+tab"],
  [/^(?:(?:go to (?:the )?)?previous tab|(?:切换到)?上一个标签页)$/i, "ctrl+shift+tab"],
  [/^(?:find(?: on (?:this |the )?page)?|search (?:this |the )?page|查找|(?:在)?(?:本页|网页|页面)内?查找)$/i, "primary+f"],
  [/^(?:scroll to (?:the )?top|(?:回到|滚到|滚动到)(?:页面)?顶部)$/i, "home"],
  [/^(?:scroll to (?:the )?bottom|(?:滚到|滚动到)(?:页面)?底部)$/i, "end"],
  [/^(?:page up|向上翻页)$/i, "pageup"],
  [/^(?:page down|向下翻页)$/i, "pagedown"],
];
const quotedLabel = /^(?:click |点击)\s*("[^"\n]+"|“[^”\n]+”|「[^」\n]+」)$/i;
const navigationLabel = /^(?:find|search|zoom in|zoom out|查找|搜索|放大|缩小)$/i;
const findQuery = /^(?:find then type "([^"“”「」]+)"|查找，然后输入“([^"“”「」]+)”)$/i;
const findField = /^(?:find(?: in (?:page|document))?|find on (?:this )?page|查找|在(?:页面|网页|文档)中查找|页内查找)$/i;

function shortcut(text: string, platform: string): string | undefined {
  const key = shortcuts.find(([pattern]) => pattern.test(text))?.[1];
  return key?.replace("primary+", platform === "darwin" ? "cmd+" : "ctrl+");
}

function scrollDelta(text: string): { dx: number; dy: number } | undefined {
  const pageFlip = /^(?:把)?(?:页面|网页)?[向往]([上下])(?:翻|拉)(一点点?|一下)?$/.exec(text);
  if (pageFlip) return { dx: 0, dy: (pageFlip[1] === "上" ? -1 : 1) * (pageFlip[2] ? 200 : 380) };
  const dir = /^(?:scroll (?:the page )?(up|down|left|right)|(?:把页面)?[向往]([上下左右])滚动?)(?:\s*(?:(\d{1,4})(?:\s*(?:px|pixels?|像素))?|(一点点?|一小段|a (?:little|bit))))?$/i.exec(text);
  if (!dir) return;
  const distance = Number(dir[3] ?? (dir[4] ? 200 : 380));
  if (distance < 1 || distance > 2_000) return;
  const axis = dir[1] ?? dir[2];
  if (/^(left|right|左|右)$/i.test(axis)) return { dx: /^(left|左)$/i.test(axis) ? -distance : distance, dy: 0 };
  return { dx: 0, dy: /^(up|上)$/i.test(axis) ? -distance : distance };
}

function usable(frame: Observation): boolean {
  return matchesScope(frame, frame) && !frame.zoomRect && frame.grant.inputPolicy === "autonomous-in-scope"
    && frame.grant.remainingBudget !== 0 && frame.grant.bounds.width > 0 && frame.grant.bounds.height > 0;
}

const one = (action: ModelAction): LoopAnswer => ({ kind: "action", action, reviewAfter: true });

/** Run exactly once per tool call, after consent and the initial observation. */
export function quickPlan(text: string, platform: string | undefined, frame: Observation): LocalPlan | undefined {
  if ((platform !== "win32" && platform !== "darwin") || !usable(frame)) return;
  if (text.length > 256 || /[\r\n\t\u2028\u2029]/u.test(text)) return;
  // Never drop a condition, negation, question or trailing instruction.
  const command = text.trim().replace(/[。.!！]$/, "").replace(/^(?:(?:please[ ,]+)|(?:请|麻烦你?)?(?:帮我)?\s*)/i, "");
  const find = findQuery.exec(command);
  if (find) {
    const query = find[1] ?? find[2];
    if (!query.trim() || query.length > 120 || frame.inspection.truncated) return;
    return { answer: { kind: "action", action: { kind: "press_keys", keys: [platform === "darwin" ? "cmd+f" : "ctrl+f"] } },
      findText: query };
  }
  const key = shortcut(command.replace(/一下$/, ""), platform);
  if (key) return { answer: one({ kind: "press_keys", keys: [key] }) };
  const scroll = scrollDelta(command);
  if (scroll) {
    const regions = frame.inspection.nodes.filter(node => node.actions.includes("scroll") && !isOcrNode(node)
      && /^(?:AXScrollArea|AXWebArea|Document|List|Pane|Table|Tree)$/i.test(node.role));
    if (regions.length === 1 && regions[0].enabled && !frame.inspection.truncated && !scroll.dx) {
      return { answer: one({ kind: "scroll", uid: regions[0].uid, scroll }) };
    }
    if (!regions.length && matchesFrame(frame, frame)) {
      return { answer: one({ kind: "scroll", normPoint: { x: 500, y: 500 }, scroll }) };
    }
    return;
  }
  const label = quotedLabel.exec(command)?.[1].slice(1, -1).trim();
  if (!label || !navigationLabel.test(label)) return;
  const matches = matchingLabels(label, frame.inspection.nodes);
  const node = matches[0];
  if (frame.inspection.truncated || matches.length !== 1 || !node.enabled
    || (isOcrNode(node) ? !matchesFrame(frame, frame) : !node.actions.includes("click"))) {
    return { answer: { kind: "ask", question: "I could not identify one available control. Can you point it out?" } };
  }
  return { answer: one({ kind: "click", label }) };
}

/** The query is bound to one new native focus, not the old frame or a coordinate. */
export function continueFind(query: string, before: Observation, fresh: Observation): LoopAnswer {
  const focused = fresh.inspection.nodes.filter(node => node.focused);
  const field = focused[0];
  if (!usable(fresh) || !matchesScope(fresh, before) || fresh.inspection.truncated || focused.length !== 1
    || !field.enabled || isOcrNode(field) || !field.actions.includes("set_value")
    || !/^(?:AXTextField|AXSearchField|Edit)$/.test(field.role) || !findField.test(field.label?.trim() ?? "")
    || before.inspection.nodes.some(node => node.focused && node.uid === field.uid)) {
    return { kind: "ask", question: "I could not verify the new Find field. Can you focus it before I continue?" };
  }
  return one({ kind: "set_value", uid: field.uid, text: query });
}
