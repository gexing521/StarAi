/**
 * The strict wire between the bound model and the machine (ADR 0342 §9).
 *
 * Everything in this file treats the model's reply as untrusted text. It is
 * parsed, not interpreted: a reply that is not exactly one well-formed answer
 * is a refusal, never a best-effort guess at what the model meant. The same
 * rule covers content read off the user's screen — a window that asks to be
 * clicked somewhere else is data, and nothing here acts on it.
 */
import {
  COMPUTER_MAX_LABEL_CHARS,
  COMPUTER_MAX_NODES,
  COMPUTER_MAX_TEXT_CHARS,
  type ComputerAction,
  type ComputerActionKind,
  type ComputerInspection,
  type ComputerNode,
  type ComputerNormRect,
} from "@pi-desktop/shared";
import { isOcrNode, matchingLabels } from "./open-skydive.js";

export const COMPUTER_ACTION_KINDS: readonly ComputerActionKind[] = [
  "click",
  "double_click",
  "triple_click",
  "right_click",
  "hover",
  "set_value",
  "press_keys",
  "scroll",
  "select",
  "drag",
];

/** Maximum sequential actions allowed inside a single `batch` answer. */
export const COMPUTER_MAX_BATCH_ACTIONS = 5;

const MIN_ZOOM_EXTENT = 40;

/** Label is model-only; it is never part of the host action protocol. */
export type ModelAction = ComputerAction & { label?: string };

export type LoopAnswer =
  | { kind: "action"; action: ModelAction; note?: string; reviewAfter?: boolean }
  /** Execute 2..5 short sequential actions without intermediate VLM round-trips. */
  | { kind: "batch"; actions: ModelAction[]; note?: string; reviewAfter?: boolean }
  /** Inspect a high-resolution crop of the bound window (or reset back to the full window). */
  | { kind: "zoom"; rect?: ComputerNormRect; reset?: boolean; note?: string }
  /** Read / restore / focus another window of a desktop-scope grant (ADR 0344). */
  | { kind: "switch"; window: string; note?: string }
  /** Launch or focus a desktop shortcut or installed application without clearing windows. */
  | { kind: "open_app"; app: string; note?: string }
  /** Open an http/https URL in the user's browser and bind to it. */
  | { kind: "open_url"; url: string; note?: string }
  /** Pause briefly for an application launch or UI transition to settle. */
  | { kind: "wait"; ms: number; note?: string }
  | { kind: "done"; summary: string }
  | { kind: "ask"; question: string };

export type AnswerParse =
  | { ok: true; answer: LoopAnswer }
  | { ok: false; reason: string };

const MAX_NOTE_CHARS = 300;
const MAX_SUMMARY_CHARS = 1_000;
const MAX_QUESTION_CHARS = 300;
const MAX_APP_CHARS = 256;
const MAX_URL_CHARS = 2_000;
const MIN_WAIT_MS = 100;
const MAX_WAIT_MS = 5_000;

function reject(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

/**
 * Pull the one JSON object out of a model reply.
 *
 * Models wrap JSON in prose and fences often enough that refusing those
 * outright would make the loop unusable, so a single fenced or bare object is
 * accepted. Two objects, or anything else, is still a refusal: picking one of
 * them would be guessing which action the model wanted.
 */
export function extractJsonObject(text: string): AnswerParse | { ok: true; value: unknown } {
  const trimmed = text.trim();
  if (!trimmed) return reject("the model returned nothing");
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fence ? fence[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return reject("the model returned no JSON object");
  const slice = candidate.slice(start, end + 1);
  try {
    const value = JSON.parse(slice) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return reject("the model returned a non-object");
    }
    return { ok: true, value };
  } catch {
    return reject("the model returned malformed JSON");
  }
}

function boundedString(value: unknown, limit: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > limit) return undefined;
  return trimmed;
}

function parsePoint(
  raw: unknown,
  label: string,
  normalized: boolean,
): { ok: true; point: { x: number; y: number } } | { ok: false; reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return reject(`malformed ${label}`);
  }
  const point = raw as Record<string, unknown>;
  if (Object.keys(point).some((key) => !["x", "y"].includes(key))) {
    return reject(`malformed ${label}`);
  }
  if (typeof point.x !== "number" || typeof point.y !== "number") {
    return reject(`malformed ${label}`);
  }
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return reject(`non-finite ${label}`);
  }
  if (normalized && (point.x < 0 || point.y < 0 || point.x > 1_000 || point.y > 1_000)) {
    return reject(`${label} must be within 0..1000`);
  }
  return { ok: true, point: { x: point.x, y: point.y } };
}

function parseNormRect(
  raw: unknown,
): { ok: true; rect: ComputerNormRect } | { ok: false; reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return reject("malformed zoom rect");
  }
  const rect = raw as Record<string, unknown>;
  if (Object.keys(rect).some((key) => !["x", "y", "width", "height"].includes(key))) {
    return reject("malformed zoom rect");
  }
  if (
    typeof rect.x !== "number"
    || typeof rect.y !== "number"
    || typeof rect.width !== "number"
    || typeof rect.height !== "number"
  ) {
    return reject("malformed zoom rect");
  }
  if (
    !Number.isFinite(rect.x)
    || !Number.isFinite(rect.y)
    || !Number.isFinite(rect.width)
    || !Number.isFinite(rect.height)
  ) {
    return reject("non-finite zoom rect");
  }
  if (
    rect.x < 0
    || rect.y < 0
    || rect.width < MIN_ZOOM_EXTENT
    || rect.height < MIN_ZOOM_EXTENT
    || rect.width > 1_000
    || rect.height > 1_000
    || rect.x + rect.width > 1_000
    || rect.y + rect.height > 1_000
  ) {
    return reject("zoom rect must lie within 0..1000 with width and height at least 40");
  }
  return {
    ok: true,
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
  };
}

function parseActionBody(
  raw: unknown,
): { ok: true; action: ModelAction } | { ok: false; reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return reject("action without a body");
  const body = raw as Record<string, unknown>;
  const allowed = [
    "kind",
    "uid",
    "label",
    "mark",
    "point",
    "toPoint",
    "normPoint",
    "normToPoint",
    "text",
    "keys",
    "scroll",
    "option",
  ];
  if (Object.keys(body).some((key) => !allowed.includes(key))) {
    return reject("action body with unexpected fields");
  }
  const actionKind = body.kind;
  if (typeof actionKind !== "string" || !COMPUTER_ACTION_KINDS.includes(actionKind as ComputerActionKind)) {
    return reject("unknown action kind");
  }
  const action: ModelAction = { kind: actionKind as ComputerActionKind };
  if (body.label !== undefined) {
    const label = boundedString(body.label, COMPUTER_MAX_LABEL_CHARS);
    if (!label || !["click", "double_click", "triple_click", "right_click", "hover"].includes(action.kind)) {
      return reject("expected a nonempty label for a click or hover");
    }
    if (Object.keys(body).some((key) => key !== "kind" && key !== "label")) {
      return reject("a label must be the only target");
    }
    return { ok: true, action: { kind: action.kind, label } };
  }

  if (body.uid !== undefined) {
    const uid = boundedString(body.uid, 256);
    if (!uid) return reject("malformed element id");
    action.uid = uid;
  }
  if (body.mark !== undefined) {
    if (
      typeof body.mark !== "number"
      || !Number.isInteger(body.mark)
      || body.mark < 1
      || body.mark > COMPUTER_MAX_NODES
    ) {
      return reject("malformed element mark");
    }
    action.mark = body.mark;
  }
  if (body.point !== undefined) {
    const parsed = parsePoint(body.point, "point", false);
    if (!parsed.ok) return parsed;
    action.point = parsed.point;
  }
  if (body.toPoint !== undefined) {
    const parsed = parsePoint(body.toPoint, "toPoint", false);
    if (!parsed.ok) return parsed;
    action.toPoint = parsed.point;
  }
  if (body.normPoint !== undefined) {
    const parsed = parsePoint(body.normPoint, "normPoint", true);
    if (!parsed.ok) return parsed;
    action.normPoint = parsed.point;
  }
  if (body.normToPoint !== undefined) {
    const parsed = parsePoint(body.normToPoint, "normToPoint", true);
    if (!parsed.ok) return parsed;
    action.normToPoint = parsed.point;
  }

  const hasStartTarget = Boolean(action.uid || action.mark !== undefined || action.point || action.normPoint);
  if (action.kind === "drag") {
    const hasStartPoint = Boolean(action.point || action.normPoint);
    const hasEndPoint = Boolean(action.toPoint || action.normToPoint);
    if (!hasStartPoint || !hasEndPoint) {
      return reject("drag requires start and destination coordinates");
    }
  } else if (action.kind !== "press_keys" && !hasStartTarget) {
    return reject("action names neither an element nor a point");
  }

  if (body.text !== undefined) {
    if (typeof body.text !== "string" || body.text.length > COMPUTER_MAX_TEXT_CHARS) {
      return reject("malformed text");
    }
    action.text = body.text;
  }
  if (body.keys !== undefined) {
    if (!Array.isArray(body.keys) || body.keys.length < 1 || body.keys.length > 16) {
      return reject("malformed keys");
    }
    const keys: string[] = [];
    for (const entry of body.keys) {
      const chord = boundedString(entry, 64);
      if (!chord) return reject("malformed key chord");
      keys.push(chord);
    }
    action.keys = keys;
  }
  if (body.scroll !== undefined) {
    if (!body.scroll || typeof body.scroll !== "object" || Array.isArray(body.scroll)) {
      return reject("malformed scroll");
    }
    const scroll = body.scroll as Record<string, unknown>;
    if (Object.keys(scroll).some((key) => !["dx", "dy"].includes(key))) return reject("malformed scroll");
    if (typeof scroll.dx !== "number" || typeof scroll.dy !== "number") return reject("malformed scroll");
    if (!Number.isFinite(scroll.dx) || !Number.isFinite(scroll.dy)) return reject("non-finite scroll");
    action.scroll = { dx: scroll.dx, dy: scroll.dy };
  }
  if (body.option !== undefined) {
    const option = boundedString(body.option, COMPUTER_MAX_LABEL_CHARS);
    if (!option) return reject("malformed select option");
    action.option = option;
  }

  // Per-kind requirements, so a missing field is refused here rather than
  // becoming a host-side rejection one round trip later.
  if (action.kind === "set_value" && action.text === undefined) return reject("set_value without text");
  if (action.kind === "press_keys" && !action.keys) return reject("press_keys without keys");
  if (action.kind === "select" && !action.option) return reject("select without an option");
  if (action.kind === "scroll" && !action.scroll) return reject("scroll without a delta");

  return { ok: true, action };
}

/** Parse one answer. Unknown keys are refused so the schema cannot grow. */
export function parseLoopAnswer(text: string): AnswerParse {
  const extracted = extractJsonObject(text);
  if ("ok" in extracted && extracted.ok === false) return extracted;
  const value = (extracted as { ok: true; value: unknown }).value as Record<string, unknown>;

  const kind = value.kind;
  if (kind === "done") {
    const summary = boundedString(value.summary, MAX_SUMMARY_CHARS);
    if (!summary) return reject("done without a summary");
    if (Object.keys(value).some((key) => !["kind", "summary"].includes(key))) {
      return reject("done with unexpected fields");
    }
    return { ok: true, answer: { kind: "done", summary } };
  }
  if (kind === "ask") {
    const question = boundedString(value.question, MAX_QUESTION_CHARS);
    if (!question) return reject("ask without a question");
    if (Object.keys(value).some((key) => !["kind", "question"].includes(key))) {
      return reject("ask with unexpected fields");
    }
    return { ok: true, answer: { kind: "ask", question } };
  }
  if (kind === "zoom") {
    if (Object.keys(value).some((key) => !["kind", "rect", "reset", "note"].includes(key))) {
      return reject("zoom with unexpected fields");
    }
    const note = value.note === undefined ? undefined : boundedString(value.note, MAX_NOTE_CHARS);
    if (value.note !== undefined && !note) return reject("malformed note");
    if (value.reset !== undefined && typeof value.reset !== "boolean") {
      return reject("zoom reset must be a boolean");
    }
    if (value.reset === true) {
      if (value.rect !== undefined) return reject("zoom reset cannot also provide rect");
      return { ok: true, answer: note ? { kind: "zoom", reset: true, note } : { kind: "zoom", reset: true } };
    }
    const parsedRect = parseNormRect(value.rect);
    if (!parsedRect.ok) return parsedRect;
    return {
      ok: true,
      answer: note ? { kind: "zoom", rect: parsedRect.rect, note } : { kind: "zoom", rect: parsedRect.rect },
    };
  }
  if (kind === "switch") {
    if (Object.keys(value).some((key) => !["kind", "window", "note"].includes(key))) {
      return reject("switch with unexpected fields");
    }
    const window = boundedString(value.window, 256);
    if (!window) return reject("switch without a window");
    const switchNote = value.note === undefined ? undefined : boundedString(value.note, MAX_NOTE_CHARS);
    if (value.note !== undefined && !switchNote) return reject("malformed note");
    return {
      ok: true,
      answer: switchNote ? { kind: "switch", window, note: switchNote } : { kind: "switch", window },
    };
  }
  if (kind === "open_app") {
    if (Object.keys(value).some((key) => !["kind", "app", "note"].includes(key))) {
      return reject("open_app with unexpected fields");
    }
    const app = boundedString(value.app, MAX_APP_CHARS);
    if (!app) return reject("open_app without an app name");
    const note = value.note === undefined ? undefined : boundedString(value.note, MAX_NOTE_CHARS);
    if (value.note !== undefined && !note) return reject("malformed note");
    return {
      ok: true,
      answer: note ? { kind: "open_app", app, note } : { kind: "open_app", app },
    };
  }
  if (kind === "open_url") {
    if (Object.keys(value).some((key) => !["kind", "url", "note"].includes(key))) {
      return reject("open_url with unexpected fields");
    }
    const url = boundedString(value.url, MAX_URL_CHARS);
    if (!url || !/^https?:\/\//i.test(url)) {
      return reject("open_url requires an http or https URL");
    }
    const note = value.note === undefined ? undefined : boundedString(value.note, MAX_NOTE_CHARS);
    if (value.note !== undefined && !note) return reject("malformed note");
    return {
      ok: true,
      answer: note ? { kind: "open_url", url, note } : { kind: "open_url", url },
    };
  }
  if (kind === "wait") {
    if (Object.keys(value).some((key) => !["kind", "ms", "note"].includes(key))) {
      return reject("wait with unexpected fields");
    }
    const rawMs = value.ms === undefined ? 1_000 : value.ms;
    if (typeof rawMs !== "number" || !Number.isFinite(rawMs) || rawMs <= 0 || rawMs > 10_000) {
      return reject("wait ms must be a positive number up to 10000");
    }
    const ms = Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, Math.round(rawMs)));
    const note = value.note === undefined ? undefined : boundedString(value.note, MAX_NOTE_CHARS);
    if (value.note !== undefined && !note) return reject("malformed note");
    return {
      ok: true,
      answer: note ? { kind: "wait", ms, note } : { kind: "wait", ms },
    };
  }
  // A request for an independent review, never a claim of success or a host action.
  if (value.reviewAfter !== undefined && typeof value.reviewAfter !== "boolean") {
    return reject("reviewAfter must be a boolean");
  }
  const review = value.reviewAfter === true ? { reviewAfter: true } : {};
  if (kind === "batch") {
    if (Object.keys(value).some((key) => !["kind", "actions", "note", "reviewAfter"].includes(key))) {
      return reject("batch with unexpected fields");
    }
    if (
      !Array.isArray(value.actions)
      || value.actions.length < 2
      || value.actions.length > COMPUTER_MAX_BATCH_ACTIONS
    ) {
      return reject(`batch requires 2 to ${COMPUTER_MAX_BATCH_ACTIONS} actions`);
    }
    const actions: ModelAction[] = [];
    for (const item of value.actions) {
      const parsed = parseActionBody(item);
      if (!parsed.ok) return parsed;
      actions.push(parsed.action);
    }
    const note = value.note === undefined ? undefined : boundedString(value.note, MAX_NOTE_CHARS);
    if (value.note !== undefined && !note) return reject("malformed note");
    return { ok: true, answer: { kind: "batch", actions, ...(note ? { note } : {}), ...review } };
  }
  if (kind !== "action") return reject("unknown answer kind");

  if (Object.keys(value).some((key) => !["kind", "action", "note", "reviewAfter"].includes(key))) {
    return reject("action with unexpected fields");
  }
  const parsed = parseActionBody(value.action);
  if (!parsed.ok) return parsed;
  const note = value.note === undefined ? undefined : boundedString(value.note, MAX_NOTE_CHARS);
  if (value.note !== undefined && !note) return reject("malformed note");
  return { ok: true, answer: { kind: "action", action: parsed.action, ...(note ? { note } : {}), ...review } };
}

export type ValidationResult =
  | { ok: true; action: ComputerAction; node?: ComputerNode }
  | { ok: false; reason: string };

function mapNormalizedToWindowPoint(
  norm: { x: number; y: number },
  bounds: { width: number; height: number },
  zoomRect?: ComputerNormRect,
): { x: number; y: number } {
  const winNormX = zoomRect ? zoomRect.x + (norm.x / 1_000) * zoomRect.width : norm.x;
  const winNormY = zoomRect ? zoomRect.y + (norm.y / 1_000) * zoomRect.height : norm.y;
  return {
    x: Math.min(bounds.width, Math.max(0, (winNormX / 1_000) * bounds.width)),
    y: Math.min(bounds.height, Math.max(0, (winNormY / 1_000) * bounds.height)),
  };
}

/**
 * Bind an answer to the observation it was produced from.
 *
 * The model may only name elements it was just shown, and may only ask for an
 * action that element actually offers. A coordinate (raw or normalized 0..1000,
 * mapped through `zoomRect` when zoomed in) is converted into physical window
 * pixels and attached to the basis of the inspection it came from here, so
 * HiDPI scaling never skews clicks and the model cannot claim a geometry the
 * host never measured.
 *
 * OCR-synthesized nodes (`source: "ocr"`) carry no native accessibility handle
 * and are resolved locally to a basis-bound window coordinate at the text box
 * centre so host-core applies the exact same freshness and bounds checks.
 */
export function validateAnswerAction(
  action: ModelAction,
  inspection: ComputerInspection,
  zoomRect?: ComputerNormRect,
): ValidationResult {
  if (inspection.secureInput) return { ok: false, reason: "secure input is active" };
  const { label, ...next } = action;
  let node: ComputerNode | undefined;

  if (label !== undefined) {
    const matches = matchingLabels(label, inspection.nodes);
    if (!matches.length) return reject("no element has that exact label");
    if (matches.length !== 1) return reject("ambiguous label; inspect the controls before choosing a mark");
    next.uid = matches[0].uid;
  }

  if (next.mark !== undefined) {
    const marked = inspection.nodes[next.mark - 1];
    delete next.mark;
    if (!marked) return { ok: false, reason: "the mark index is not in the current observation" };
    next.uid = marked.uid;
  }

  if (next.uid) {
    node = inspection.nodes.find((candidate) => candidate.uid === next.uid);
    if (!node) return { ok: false, reason: "the element is not in the current observation" };
    if (!node.enabled) return { ok: false, reason: "the element is disabled" };
    if (isOcrNode(node)) {
      if (next.normPoint || next.point || next.toPoint || next.normToPoint) {
        return reject("an OCR element cannot be combined with coordinates");
      }
      if (!node.bounds || !inspection.bounds || inspection.bounds.width < 1 || inspection.bounds.height < 1) {
        return { ok: false, reason: "the OCR element has no measured bounds" };
      }
      if (next.kind === "drag") {
        return { ok: false, reason: "drag requires start and destination coordinates" };
      }
      const centerX = node.bounds.x + node.bounds.width / 2 - inspection.bounds.x;
      const centerY = node.bounds.y + node.bounds.height / 2 - inspection.bounds.y;
      delete next.uid;
      if (next.kind !== "press_keys") {
        next.point = {
          x: Math.min(inspection.bounds.width, Math.max(0, centerX)),
          y: Math.min(inspection.bounds.height, Math.max(0, centerY)),
        };
      }
    } else if (next.kind === "set_value") {
      if (!node.hasValue && !node.actions.includes("set_value")) {
        return { ok: false, reason: "the element holds no value" };
      }
    } else if (next.kind === "hover" || next.kind === "triple_click") {
      if (!node.actions.includes(next.kind) && !node.bounds) {
        return { ok: false, reason: "the element has no bounds for pointer targeting" };
      }
    } else if (next.kind !== "press_keys" && !node.actions.includes(next.kind)) {
      return { ok: false, reason: "the element does not offer that action" };
    }
  }

  if (next.normPoint) {
    if (!inspection.bounds || inspection.bounds.width < 1 || inspection.bounds.height < 1) {
      return { ok: false, reason: "the scope has no measured bounds" };
    }
    next.point = mapNormalizedToWindowPoint(next.normPoint, inspection.bounds, zoomRect);
    delete next.normPoint;
  }

  if (next.normToPoint) {
    if (!inspection.bounds || inspection.bounds.width < 1 || inspection.bounds.height < 1) {
      return { ok: false, reason: "the scope has no measured bounds" };
    }
    next.toPoint = mapNormalizedToWindowPoint(next.normToPoint, inspection.bounds, zoomRect);
    delete next.normToPoint;
  }

  if (next.point) {
    if (!inspection.bounds) return { ok: false, reason: "the scope has no measured bounds" };
    const { width, height } = inspection.bounds;
    if (next.point.x < 0 || next.point.y < 0 || next.point.x > width || next.point.y > height) {
      return { ok: false, reason: "the point is outside the scope" };
    }
    // The basis is the host's own measurement, never the model's claim.
    next.basis = { revision: inspection.revision, bounds: inspection.bounds };
  }

  if (next.toPoint) {
    if (!inspection.bounds) return { ok: false, reason: "the scope has no measured bounds" };
    const { width, height } = inspection.bounds;
    if (next.toPoint.x < 0 || next.toPoint.y < 0 || next.toPoint.x > width || next.toPoint.y > height) {
      return { ok: false, reason: "the destination point is outside the scope" };
    }
    next.basis = { revision: inspection.revision, bounds: inspection.bounds };
  }

  return { ok: true, action: next, node };
}
