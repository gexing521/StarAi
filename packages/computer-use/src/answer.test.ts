import { describe, expect, it } from "vitest";
import type { ComputerInspection, ComputerNode } from "@pi-desktop/shared";

import { extractJsonObject, parseLoopAnswer, validateAnswerAction } from "./answer.js";

function node(overrides: Partial<ComputerNode> = {}): ComputerNode {
  return {
    uid: "0.1#ab",
    role: "AXButton",
    label: "Save",
    hasValue: false,
    enabled: true,
    focused: false,
    bounds: { x: 10, y: 20, width: 80, height: 24 },
    actions: ["click"],
    ...overrides,
  };
}

function inspection(nodes: ComputerNode[] = [node()], overrides: Partial<ComputerInspection> = {}): ComputerInspection {
  return {
    grantId: "cug_1",
    revision: 3,
    bounds: { x: 100, y: 100, width: 800, height: 600 },
    fidelity: "full",
    nodes,
    truncated: false,
    secureInput: false,
    ...overrides,
  };
}

describe("extractJsonObject", () => {
  it("accepts a bare object and a fenced one", () => {
    expect(extractJsonObject('{"kind":"done","summary":"ok"}')).toMatchObject({ ok: true });
    expect(extractJsonObject('```json\n{"kind":"done","summary":"ok"}\n```')).toMatchObject({ ok: true });
    expect(extractJsonObject('Sure!\n{"kind":"done","summary":"ok"}')).toMatchObject({ ok: true });
  });

  it("refuses empty, prose-only, and malformed replies", () => {
    for (const text of ["", "   ", "I clicked the button.", "{not json}", "[1,2]"]) {
      expect(extractJsonObject(text), text).toMatchObject({ ok: false });
    }
  });
});

describe("parseLoopAnswer", () => {
  it("parses a window switch and refuses a malformed one", () => {
    expect(parseLoopAnswer('{"kind":"switch","window":"88:4","note":"the inbox"}')).toEqual({
      ok: true,
      answer: { kind: "switch", window: "88:4", note: "the inbox" },
    });
    for (const text of [
      '{"kind":"switch"}',
      '{"kind":"switch","window":"  "}',
      '{"kind":"switch","window":"88:4","targetId":"77:12"}',
      // A switch carries a window and nothing else: it must not smuggle an
      // action past the per-step validation.
      '{"kind":"switch","window":"88:4","action":{"kind":"click","uid":"0.1#ab"}}',
    ]) {
      expect(parseLoopAnswer(text), text).toMatchObject({ ok: false });
    }
  });

  it("parses the three answer kinds", () => {
    expect(parseLoopAnswer('{"kind":"done","summary":"dark mode is on"}')).toEqual({
      ok: true,
      answer: { kind: "done", summary: "dark mode is on" },
    });
    expect(parseLoopAnswer('{"kind":"ask","question":"which account?"}')).toEqual({
      ok: true,
      answer: { kind: "ask", question: "which account?" },
    });
    expect(
      parseLoopAnswer('{"kind":"action","action":{"kind":"click","uid":"0.1#ab"},"note":"the Save button"}'),
    ).toEqual({
      ok: true,
      answer: { kind: "action", action: { kind: "click", uid: "0.1#ab" }, note: "the Save button" },
    });
  });

  it("parses open_app, open_url, wait, drag, mark, and normalized coordinates", () => {
    expect(parseLoopAnswer('{"kind":"open_app","app":"微信","note":"launch WeChat"}')).toEqual({
      ok: true,
      answer: { kind: "open_app", app: "微信", note: "launch WeChat" },
    });
    expect(parseLoopAnswer('{"kind":"open_url","url":"https://starlinkaisite.com"}')).toEqual({
      ok: true,
      answer: { kind: "open_url", url: "https://starlinkaisite.com" },
    });
    expect(parseLoopAnswer('{"kind":"open_url","url":"file:///C:/secret.txt"}')).toMatchObject({ ok: false });
    expect(parseLoopAnswer('{"kind":"wait","ms":1200}')).toEqual({
      ok: true,
      answer: { kind: "wait", ms: 1200 },
    });
    expect(
      parseLoopAnswer(
        '{"kind":"action","action":{"kind":"drag","normPoint":{"x":100,"y":200},"normToPoint":{"x":600,"y":200}}}',
      ),
    ).toEqual({
      ok: true,
      answer: {
        kind: "action",
        action: {
          kind: "drag",
          normPoint: { x: 100, y: 200 },
          normToPoint: { x: 600, y: 200 },
        },
      },
    });
    expect(parseLoopAnswer('{"kind":"action","action":{"kind":"click","mark":1}}')).toEqual({
      ok: true,
      answer: { kind: "action", action: { kind: "click", mark: 1 } },
    });
    expect(parseLoopAnswer('{"kind":"action","action":{"kind":"press_keys","keys":["ctrl+s"]}}')).toEqual({
      ok: true,
      answer: { kind: "action", action: { kind: "press_keys", keys: ["ctrl+s"] } },
    });
  });

  it("refuses an unknown answer kind or action kind", () => {
    expect(parseLoopAnswer('{"kind":"shell","command":"rm -rf /"}')).toMatchObject({ ok: false });
    expect(parseLoopAnswer('{"kind":"action","action":{"kind":"hover_unknown","uid":"0.1#ab"}}')).toMatchObject({
      ok: false,
    });
    // drag without start and destination coordinates is still refused.
    expect(parseLoopAnswer('{"kind":"action","action":{"kind":"drag","uid":"0.1#ab"}}')).toMatchObject({
      ok: false,
    });
  });

  it("refuses fields the schema does not define, including a target or a basis", () => {
    for (const text of [
      '{"kind":"done","summary":"ok","extra":1}',
      '{"kind":"ask","question":"q","extra":1}',
      '{"kind":"action","action":{"kind":"click","uid":"0.1#ab"},"grantId":"cug_2"}',
      '{"kind":"action","action":{"kind":"click","uid":"0.1#ab","targetId":"42"}}',
      '{"kind":"action","action":{"kind":"click","uid":"0.1#ab","basis":{"revision":9,"bounds":{}}}}',
    ]) {
      expect(parseLoopAnswer(text), text).toMatchObject({ ok: false });
    }
  });

  it("requires the field each action kind needs", () => {
    for (const text of [
      '{"kind":"action","action":{"kind":"set_value","uid":"0.1#ab"}}',
      '{"kind":"action","action":{"kind":"press_keys","uid":"0.1#ab"}}',
      '{"kind":"action","action":{"kind":"select","uid":"0.1#ab"}}',
      '{"kind":"action","action":{"kind":"scroll","uid":"0.1#ab"}}',
      '{"kind":"action","action":{"kind":"click"}}',
    ]) {
      expect(parseLoopAnswer(text), text).toMatchObject({ ok: false });
    }
  });

  it("refuses non-finite and oversized values", () => {
    expect(
      parseLoopAnswer('{"kind":"action","action":{"kind":"click","point":{"x":1e999,"y":0}}}'),
    ).toMatchObject({ ok: false });
    expect(
      parseLoopAnswer(
        `{"kind":"action","action":{"kind":"set_value","uid":"0.1#ab","text":"${"x".repeat(2_001)}"}}`,
      ),
    ).toMatchObject({ ok: false });
    expect(
      parseLoopAnswer('{"kind":"action","action":{"kind":"press_keys","uid":"0.1#ab","keys":[]}}'),
    ).toMatchObject({ ok: false });
  });

  it("parses zoom, batch, hover, and triple_click while refusing invalid variants", () => {
    expect(
      parseLoopAnswer('{"kind":"zoom","rect":{"x":100,"y":200,"width":300,"height":250},"note":"inspect toolbar"}'),
    ).toEqual({
      ok: true,
      answer: {
        kind: "zoom",
        rect: { x: 100, y: 200, width: 300, height: 250 },
        note: "inspect toolbar",
      },
    });
    expect(parseLoopAnswer('{"kind":"zoom","reset":true}')).toEqual({
      ok: true,
      answer: { kind: "zoom", reset: true },
    });
    for (const invalidZoom of [
      '{"kind":"zoom"}',
      '{"kind":"zoom","rect":{"x":900,"y":0,"width":200,"height":100}}',
      '{"kind":"zoom","rect":{"x":0,"y":0,"width":20,"height":100}}',
      '{"kind":"zoom","reset":true,"rect":{"x":0,"y":0,"width":200,"height":200}}',
    ]) {
      expect(parseLoopAnswer(invalidZoom), invalidZoom).toMatchObject({ ok: false });
    }

    expect(parseLoopAnswer('{"kind":"action","action":{"kind":"hover","mark":1}}')).toEqual({
      ok: true,
      answer: { kind: "action", action: { kind: "hover", mark: 1 } },
    });
    expect(
      parseLoopAnswer('{"kind":"action","action":{"kind":"triple_click","normPoint":{"x":120,"y":340}}}'),
    ).toEqual({
      ok: true,
      answer: { kind: "action", action: { kind: "triple_click", normPoint: { x: 120, y: 340 } } },
    });

    const parsedBatch = parseLoopAnswer(
      '{"kind":"batch","actions":[{"kind":"click","mark":1},{"kind":"set_value","mark":1,"text":"hello"},{"kind":"press_keys","keys":["enter"]}],"note":"fill and submit"}',
    );
    expect(parsedBatch).toEqual({
      ok: true,
      answer: {
        kind: "batch",
        note: "fill and submit",
        actions: [
          { kind: "click", mark: 1 },
          { kind: "set_value", mark: 1, text: "hello" },
          { kind: "press_keys", keys: ["enter"] },
        ],
      },
    });
    expect(parseLoopAnswer('{"kind":"batch","actions":[{"kind":"click","mark":1}]}')).toMatchObject({ ok: false });
    expect(
      parseLoopAnswer(
        '{"kind":"batch","actions":[{"kind":"press_keys","keys":["a"]},{"kind":"press_keys","keys":["b"]},{"kind":"press_keys","keys":["c"]},{"kind":"press_keys","keys":["d"]},{"kind":"press_keys","keys":["e"]},{"kind":"press_keys","keys":["f"]}]}',
      ),
    ).toMatchObject({ ok: false });
  });
});

describe("validateAnswerAction", () => {
  it("binds only one exact normalized label, never a value, substring, or disabled control", () => {
    const request = { kind: "click", label: "save as" } as const;
    const match = node({ label: " Save  As " });
    expect(validateAnswerAction(request, inspection([match]))).toMatchObject({ ok: true, action: { uid: match.uid } });
    for (const nodes of [
      [match, node({ uid: "other", label: "SAVE AS" })],
      [node({ label: "Save as PDF" })],
      [node({ label: "Other", value: "Save As" })],
      [{ ...match, enabled: false }],
      [{ ...match, actions: [] }],
    ]) expect(validateAnswerAction(request, inspection(nodes)).ok).toBe(false);
  });

  it("rejects mixed selectors, invalid labels and non-pointer label actions", () => {
    for (const fields of [
      { label: " " }, { label: 42 }, { label: "x".repeat(2000) }, { uid: "other" }, { mark: 1 },
      { normPoint: { x: 1, y: 2 } }, { point: { x: 1, y: 2 } }, { kind: "press_keys", keys: ["enter"] },
    ]) {
      const action = { kind: "click", label: "Save", ...fields };
      expect(parseLoopAnswer(JSON.stringify({ kind: "action", action })).ok).toBe(false);
    }
  });

  it("binds a coordinate to the host's own measurement", () => {
    const result = validateAnswerAction({ kind: "click", point: { x: 5, y: 6 } }, inspection());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The basis is the inspection's, so a model cannot claim a geometry.
    expect(result.action.basis).toEqual({ revision: 3, bounds: { x: 100, y: 100, width: 800, height: 600 } });
  });

  it("refuses a uid the observation did not contain", () => {
    const result = validateAnswerAction({ kind: "click", uid: "9.9#ff" }, inspection());
    expect(result).toMatchObject({ ok: false });
  });

  it("refuses an action the element does not offer", () => {
    const result = validateAnswerAction({ kind: "right_click", uid: "0.1#ab" }, inspection());
    expect(result).toMatchObject({ ok: false });
  });

  it("refuses typing into an element that holds no value", () => {
    const result = validateAnswerAction({ kind: "set_value", uid: "0.1#ab", text: "hi" }, inspection());
    expect(result).toMatchObject({ ok: false });
    const field = node({ uid: "0.2#cd", role: "AXTextField", hasValue: true, actions: [] });
    expect(
      validateAnswerAction({ kind: "set_value", uid: "0.2#cd", text: "hi" }, inspection([field])).ok,
    ).toBe(true);
  });

  it("refuses a disabled element", () => {
    const disabled = node({ enabled: false });
    expect(validateAnswerAction({ kind: "click", uid: disabled.uid }, inspection([disabled]))).toMatchObject({
      ok: false,
    });
  });

  it("refuses a point outside the scope", () => {
    expect(validateAnswerAction({ kind: "click", point: { x: 5_000, y: 1 } }, inspection())).toMatchObject({
      ok: false,
    });
    expect(validateAnswerAction({ kind: "click", point: { x: -1, y: 1 } }, inspection())).toMatchObject({
      ok: false,
    });
  });

  it("refuses everything while secure input is active", () => {
    const secure = inspection([node()], { secureInput: true });
    expect(validateAnswerAction({ kind: "click", uid: "0.1#ab" }, secure)).toMatchObject({ ok: false });
  });

  it("allows press_keys without an element action, since keys go to the process", () => {
    const result = validateAnswerAction({ kind: "press_keys", uid: "0.1#ab", keys: ["cmd+s"] }, inspection());
    expect(result.ok).toBe(true);
    const windowWide = validateAnswerAction({ kind: "press_keys", keys: ["ctrl+s"] }, inspection());
    expect(windowWide.ok).toBe(true);
  });

  it("resolves Set-of-Mark indices and maps normalized 0..1000 coordinates to physical window bounds", () => {
    const byMark = validateAnswerAction({ kind: "click", mark: 1 }, inspection());
    expect(byMark.ok).toBe(true);
    if (byMark.ok) {
      expect(byMark.action.uid).toBe("0.1#ab");
      expect(byMark.action.mark).toBeUndefined();
    }

    const byNorm = validateAnswerAction(
      { kind: "click", normPoint: { x: 500, y: 250 } },
      inspection([node()], { bounds: { x: 0, y: 0, width: 2560, height: 1440 } }),
    );
    expect(byNorm.ok).toBe(true);
    if (byNorm.ok) {
      expect(byNorm.action.point).toEqual({ x: 1280, y: 360 });
      expect(byNorm.action.normPoint).toBeUndefined();
      expect(byNorm.action.basis).toEqual({
        revision: 3,
        bounds: { x: 0, y: 0, width: 2560, height: 1440 },
      });
    }
  });

  it("allows set_value on Windows rich inputs that advertise set_value even without UIA ValuePattern", () => {
    const richEdit = node({
      uid: "0.3#ef",
      role: "Edit",
      hasValue: false,
      actions: ["click", "set_value"],
    });
    const result = validateAnswerAction(
      { kind: "set_value", uid: "0.3#ef", text: "你好世界" },
      inspection([richEdit]),
    );
    expect(result.ok).toBe(true);
  });

  it("maps zoomed normPoint coordinates back to full window physical bounds", () => {
    const result = validateAnswerAction(
      { kind: "click", normPoint: { x: 500, y: 500 } },
      inspection([node()], { bounds: { x: 100, y: 50, width: 1000, height: 800 } }),
      { x: 200, y: 400, width: 200, height: 200 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Centre of [200..400, 400..600] in 0..1000 is (300, 500) -> (300px, 400px).
    expect(result.action.point).toEqual({ x: 300, y: 400 });
    expect(result.action.basis).toEqual({
      revision: 3,
      bounds: { x: 100, y: 50, width: 1000, height: 800 },
    });
  });

  it("resolves OCR fallback marks into basis-bound window coordinates without passing a fake uid", () => {
    const ocrNode = node({
      uid: "ocr:1",
      source: "ocr",
      role: "OCR",
      label: "发送",
      bounds: { x: 500, y: 300, width: 80, height: 30 },
      actions: ["click", "double_click", "triple_click", "right_click", "hover", "set_value"],
    });
    const result = validateAnswerAction(
      { kind: "click", mark: 1 },
      inspection([ocrNode], { bounds: { x: 100, y: 100, width: 800, height: 600 } }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.action.uid).toBeUndefined();
    expect(result.action.point).toEqual({ x: 440, y: 215 });
    expect(result.action.basis).toEqual({
      revision: 3,
      bounds: { x: 100, y: 100, width: 800, height: 600 },
    });
    expect(result.node?.label).toBe("发送");
  });

  it("allows hover and triple_click on enabled a11y nodes with bounds", () => {
    expect(validateAnswerAction({ kind: "hover", uid: "0.1#ab" }, inspection()).ok).toBe(true);
    expect(validateAnswerAction({ kind: "triple_click", uid: "0.1#ab" }, inspection()).ok).toBe(true);
    const noBounds = node({ bounds: undefined });
    expect(validateAnswerAction({ kind: "hover", uid: "0.1#ab" }, inspection([noBounds])).ok).toBe(false);
  });
});
