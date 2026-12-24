/**
 * Adapted from Valen-Team/open-skydive desktop/action-stream.mjs and
 * src/planning-turn.mjs (Apache-2.0), 803652aff4b231e18d2056546c87d454b7727094.
 * StarAI receives cumulative text, previews one pointer and never commits a
 * prefix. The final response still goes through the normal closed parser.
 */
import type { ComputerCursorEvent } from "@pi-desktop/shared";
import { parseLoopAnswer, validateAnswerAction, type AnswerParse, type ModelAction, type ValidationResult } from "./answer.js";
import { matchesFrame, matchesScope } from "./open-skydive.js";
import type { DecisionRequest, Observation } from "./prompt.js";

export type Decide = (request: DecisionRequest, onText?: (text: string) => void) => Promise<string>;

export function cursorPoint(frame: Observation, validated: Extract<ValidationResult, { ok: true }>) {
  const bounds = validated.node?.bounds;
  if (bounds) return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  const point = validated.action.point;
  if (point) return { x: frame.grant.bounds.x + point.x, y: frame.grant.bounds.y + point.y };
}

const envelope = /^\s*(?:```(?:json)?\s*)?\{\s*"kind"\s*:\s*"(action|batch)"\s*,\s*"(action|actions)"\s*:\s*(\[\s*)?$/;

// A fresh scanner per decision. Braces in quoted text never complete a candidate.
function firstCandidate(notify: (action: ModelAction) => void) {
  let previous = "", start = 0, depth = 0;
  let quoted = false, escaped = false, closed = false;
  return (text: string) => {
    if (closed) return;
    if (text.length > 65_536 || !text.startsWith(previous)) {
      closed = true;
      return;
    }
    const from = previous.length;
    previous = text;
    for (let i = from; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') quoted = false;
        continue;
      }
      if (c === '"') quoted = true;
      if (c === "{" && ++depth === 2) {
        const prefix = envelope.exec(text.slice(0, i));
        const batch = prefix?.[1] === "batch";
        if (!prefix || batch !== (prefix[2] === "actions") || batch !== !!prefix[3]) {
          closed = true;
          return;
        }
        start = i;
      }
      if (c !== "}" || --depth !== 1) continue;
      closed = true;
      const parsed = parseLoopAnswer(`{"kind":"action","action":${text.slice(start, i + 1)}}`);
      if (parsed.ok && parsed.answer.kind === "action") notify(parsed.answer.action);
      return;
    }
  };
}

/** No host input, model tools, label text or additional capture in this channel. */
export async function planWithPreview(
  request: DecisionRequest, frame: Observation, decide: Decide, interrupted: () => boolean,
  draw?: (event: ComputerCursorEvent) => void,
): Promise<AnswerParse> {
  let live = true;
  let preview: ModelAction | undefined;
  const { grant } = frame;
  const scan = firstCandidate(action => {
    if (!live || !draw || interrupted() || !matchesScope(frame, frame)) return;
    const validated = validateAnswerAction(action, frame.inspection, frame.zoomRect);
    if (!validated.ok || (validated.action.point && !matchesFrame(frame, frame))) return;
    const point = cursorPoint(frame, validated);
    const { x, y, width, height } = grant.bounds;
    if (!point || point.x < x || point.x >= x + width || point.y < y || point.y >= y + height) return;
    preview = action;
    draw({ kind: "move", grantId: grant.grantId, ...point });
  });
  try {
    const result = parseLoopAnswer(await decide(request, draw ? scan : undefined));
    const answer = result.ok ? result.answer : undefined;
    const first = answer?.kind === "action" ? answer.action : answer?.kind === "batch" ? answer.actions[0] : undefined;
    if (preview && !interrupted() && JSON.stringify(first) !== JSON.stringify(preview)) {
      draw?.({ kind: "show", grantId: grant.grantId, bounds: grant.bounds });
    }
    return result;
  } finally {
    live = false;
  }
}
