import { describe, expect, it } from "vitest";
import type { ComputerAction, ComputerCursorEvent, ComputerGrantView, ComputerNode } from "@pi-desktop/shared";

import { runComputerLoop, type ComputerLoopDeps } from "./loop.js";
import { renderObservation, type Observation } from "./prompt.js";

function grant(overrides: Partial<ComputerGrantView> = {}): ComputerGrantView {
  return {
    grantId: "cug_1",
    revision: 3,
    scope: "desktop",
    targetId: "77:12",
    targetLabel: "Example — Document",
    appKey: "example",
    bounds: { x: 100, y: 100, width: 800, height: 600 },
    inputPolicy: "autonomous-in-scope",
    capture: "a11y-only",
    remainingBudget: 10,
    sessionId: "session-1",
    createdAt: "2026-11-04T00:00:00.000Z",
    expiresAt: "2026-11-04T00:15:00.000Z",
    state: "active",
    ...overrides,
  };
}

const saveButton: ComputerNode = {
  uid: "0.1#ab",
  role: "AXButton",
  label: "Save",
  hasValue: false,
  enabled: true,
  focused: false,
  bounds: { x: 150, y: 200, width: 80, height: 24 },
  actions: ["click"],
};

function observation(nodes: ComputerNode[] = [saveButton], overrides: Partial<Observation> = {}): Observation {
  return {
    grant: grant(),
    inspection: {
      grantId: "cug_1",
      revision: 3,
      bounds: { x: 100, y: 100, width: 800, height: 600 },
      fidelity: "full",
      nodes,
      truncated: false,
      secureInput: false,
    },
    ...overrides,
  };
}

type Harness = {
  deps: ComputerLoopDeps;
  acted: ComputerAction[];
  cursor: ComputerCursorEvent[];
  decisions: number;
};

function harness(answers: string[], options: { act?: () => void; observe?: () => Observation } = {}): Harness {
  const acted: ComputerAction[] = [];
  const cursor: ComputerCursorEvent[] = [];
  const state = { decisions: 0 };
  const deps: ComputerLoopDeps = {
    observe: async () => (options.observe ? options.observe() : observation()),
    act: async (action) => {
      options.act?.();
      acted.push(action);
      return { grantId: "cug_1", revision: 3, remainingBudget: 9, dispatched: "accessibility-action" };
    },
    decide: async () => {
      const answer = answers[Math.min(state.decisions, answers.length - 1)];
      state.decisions += 1;
      return answer;
    },
    onCursor: (event) => cursor.push(event),
  };
  return {
    deps,
    acted,
    cursor,
    get decisions() {
      return state.decisions;
    },
  };
}

function coded(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

describe("Open Skydive text targets", () => {
  const pixels = grant({ capture: "a11y-and-pixels" });
  const ocr = { ...saveButton, uid: "ocr:1", source: "ocr" as const, label: "保存" };
  const frame = (nodes: ComputerNode[] = [ocr]) => observation(nodes, {
    grant: pixels, capture: { mimeType: "image/png", base64: "AAAA" },
  });
  const click = '{"kind":"action","action":{"kind":"click","mark":1}}';
  const done = '{"kind":"done","summary":"finished"}';

  it("uses a unique accessibility label without a pixel grant", async () => {
    const h = harness(['{"kind":"action","action":{"kind":"click","label":"ＳＡＶＥ"}}', done]);
    await runComputerLoop({ instruction: "save" }, h.deps);
    expect(h.acted).toEqual([{ kind: "click", uid: saveButton.uid }]);
  });

  it("rechecks OCR without redirecting the click or trusting a recycled mark", async () => {
    let reads = 0;
    const h = harness(['{"kind":"action","action":{"kind":"click","label":"保存"}}', done], {
      observe: () => ++reads === 1 ? frame() : frame([
        { ...ocr, label: "取消" },
        { ...ocr, uid: "ocr:2", bounds: { x: 151, y: 200, width: 80, height: 24 } },
      ]),
    });
    await runComputerLoop({ instruction: "save" }, h.deps);
    expect(h.acted).toEqual([{
      kind: "click", point: { x: 90, y: 112 }, basis: { revision: 3, bounds: pixels.bounds },
    }]);
  });

  it.each([
    ["moved", frame([{ ...ocr, bounds: { x: 230, y: 200, width: 80, height: 24 } }])],
    ["missing", frame([])],
    ["renamed", frame([{ ...ocr, label: "取消" }])],
    ["duplicated", frame([ocr, { ...ocr, uid: "ocr:2" }])],
    ["rebound", { ...frame(), grant: { ...pixels, targetId: "88:4" } }],
    ["resized", { ...frame(), inspection: { ...frame().inspection, revision: 4 } }],
    ["secure", { ...frame(), inspection: { ...frame().inspection, secureInput: true } }],
    ["revoked pixels", observation([ocr])],
  ] as const)("does not dispatch a stale OCR mark: %s", async (_, fresh) => {
    let reads = 0;
    const h = harness([click, done], { observe: () => ++reads === 1 ? frame() : fresh });
    const result = await runComputerLoop({ instruction: "save" }, h.deps);
    expect(h.acted).toEqual([]);
    expect(result.steps[0]).toMatchObject({ ok: false });
  });

  it("stops a batch when the second OCR target disappears", async () => {
    let reads = 0;
    const h = harness([
      '{"kind":"batch","actions":[{"kind":"click","uid":"ocr:1"},{"kind":"click","mark":1},{"kind":"press_keys","keys":["enter"]}]}', done,
    ], { observe: () => ++reads <= 2 ? frame() : frame([]) });
    await runComputerLoop({ instruction: "save" }, { ...h.deps, batchStepDelayMs: 0 });
    expect(h.acted.map((action) => action.kind)).toEqual(["click"]);
  });
});

describe("runComputerLoop", () => {
  it("acts once and stops on done", async () => {
    const h = harness([
      '{"kind":"action","action":{"kind":"click","uid":"0.1#ab"}}',
      '{"kind":"done","summary":"saved"}',
    ]);
    const result = await runComputerLoop({ instruction: "save the document" }, h.deps);
    expect(result.outcome).toBe("done");
    expect(h.acted).toEqual([{ kind: "click", uid: "0.1#ab" }]);
    expect(result.steps.filter((step) => step.ok && step.action === "click")).toHaveLength(1);
    // The model's claim is labelled, never presented as the loop's own report.
    expect(result.summary).toContain("Model's account: saved");
    expect(result.summary).toContain("Dispatched 1 of 1 action");
  });

  it("observeOnly describes the scope and dispatches nothing", async () => {
    const h = harness(['{"kind":"action","action":{"kind":"click","uid":"0.1#ab"}}']);
    const result = await runComputerLoop({ instruction: "what is on screen", observeOnly: true }, h.deps);
    expect(result.outcome).toBe("done");
    expect(h.acted).toEqual([]);
    expect(h.decisions).toBe(0, "observe-only never asks the model to act");
    expect(result.summary).toContain("1 accessible element");
  });

  it("stops at the step limit without claiming success", async () => {
    const h = harness(['{"kind":"action","action":{"kind":"click","uid":"0.1#ab"}}']);
    const result = await runComputerLoop({ instruction: "click forever", maxSteps: 3 }, h.deps);
    expect(result.outcome).toBe("step-limit");
    expect(h.acted).toHaveLength(3);
    expect(result.summary).toContain("may be unfinished");
  });

  it("runs beyond 40 steps when maxSteps is omitted and grant budget is unlimited", async () => {
    const unlimitedObservation = observation([saveButton], {
      grant: grant({ remainingBudget: null, capture: "a11y-and-pixels" }),
    });
    expect(renderObservation(unlimitedObservation)).toContain("Steps left in this grant: unlimited");

    const answers = [
      ...Array.from({ length: 45 }, () => '{"kind":"action","action":{"kind":"click","uid":"0.1#ab"}}'),
      '{"kind":"done","summary":"finished all 45 steps"}',
    ];
    const h = harness(answers, { observe: () => unlimitedObservation });
    const result = await runComputerLoop({ instruction: "complete long workflow" }, h.deps);
    expect(result.outcome).toBe("done");
    expect(h.acted).toHaveLength(45);
    expect(result.summary).toContain("Dispatched 45 of 45 actions");
  });

  it("gives up after repeated unusable answers", async () => {
    const h = harness(["I clicked Save for you."]);
    const result = await runComputerLoop({ instruction: "save" }, h.deps);
    expect(result.outcome).toBe("failed");
    expect(result.errorCode).toBe("COMPUTER_ACTION_REJECTED");
    expect(h.acted).toEqual([]);
  });

  it("surfaces a question instead of guessing", async () => {
    const h = harness(['{"kind":"ask","question":"which document?"}']);
    const result = await runComputerLoop({ instruction: "save it" }, h.deps);
    expect(result.outcome).toBe("needs-user");
    expect(result.question).toBe("which document?");
    expect(h.acted).toEqual([]);
  });

  it("treats a revoked grant as terminal and stops immediately", async () => {
    const h = harness(['{"kind":"action","action":{"kind":"click","uid":"0.1#ab"}}'], {
      act: () => {
        throw coded("COMPUTER_GRANT_EXPIRED");
      },
    });
    const result = await runComputerLoop({ instruction: "save", maxSteps: 5 }, h.deps);
    expect(result.outcome).toBe("expired");
    expect(result.errorCode).toBe("COMPUTER_GRANT_EXPIRED");
    expect(h.decisions).toBe(1, "a terminal refusal is not retried");
  });

  it("reports a budget refusal as its own outcome", async () => {
    const h = harness(['{"kind":"action","action":{"kind":"click","uid":"0.1#ab"}}'], {
      act: () => {
        throw coded("COMPUTER_BUDGET_EXHAUSTED");
      },
    });
    const result = await runComputerLoop({ instruction: "save" }, h.deps);
    expect(result.outcome).toBe("budget-exhausted");
  });

  it("stops when the same non-terminal refusal repeats", async () => {
    const h = harness(['{"kind":"action","action":{"kind":"click","uid":"0.1#ab"}}'], {
      act: () => {
        throw coded("COMPUTER_ELEMENT_NOT_ACTIONABLE");
      },
    });
    const result = await runComputerLoop({ instruction: "save", maxSteps: 8 }, h.deps);
    expect(result.outcome).toBe("failed");
    expect(result.steps.filter((step) => !step.ok)).toHaveLength(2);
  });

  it("refuses an invented uid without reaching the host", async () => {
    const h = harness([
      '{"kind":"action","action":{"kind":"click","uid":"9.9#ff"}}',
      '{"kind":"done","summary":"gave up"}',
    ]);
    const result = await runComputerLoop({ instruction: "save" }, h.deps);
    expect(h.acted).toEqual([]);
    expect(result.steps[0]).toMatchObject({ ok: false, errorCode: "COMPUTER_ACTION_REJECTED" });
  });

  it("fails closed when the first observation is refused", async () => {
    const deps: ComputerLoopDeps = {
      observe: async () => {
        throw coded("COMPUTER_SECURE_INPUT_REFUSED");
      },
      act: async () => {
        throw new Error("must not act");
      },
      decide: async () => '{"kind":"done","summary":"x"}',
    };
    const result = await runComputerLoop({ instruction: "save" }, deps);
    expect(result.outcome).toBe("failed");
    expect(result.errorCode).toBe("COMPUTER_SECURE_INPUT_REFUSED");
  });

  it("draws the cursor around each action and hides it at the end", async () => {
    const h = harness([
      '{"kind":"action","action":{"kind":"click","uid":"0.1#ab"}}',
      '{"kind":"done","summary":"saved"}',
    ]);
    await runComputerLoop({ instruction: "save" }, h.deps);
    const kinds = h.cursor.map((event) => event.kind);
    expect(kinds[0]).toBe("show");
    expect(kinds).toContain("move");
    expect(kinds).toContain("press");
    expect(kinds[kinds.length - 1]).toBe("hide");
    const move = h.cursor.find((event) => event.kind === "move");
    // The drawn point is the element's centre, in screen coordinates.
    expect(move).toMatchObject({ x: 190, y: 212 });
  });

  it("switches to another window without spending an action", async () => {
    const asked: (string | undefined)[] = [];
    const cursor: ComputerCursorEvent[] = [];
    const answers = ['{"kind":"switch","window":"88:4","note":"the task is over there"}', '{"kind":"done","summary":"read it"}'];
    let decisions = 0;
    const deps: ComputerLoopDeps = {
      observe: async (targetId) => {
        asked.push(targetId);
        return observation([saveButton], {
          grant: grant(
            targetId
              ? { targetId, targetLabel: "Other — Inbox", revision: 4, bounds: { x: 0, y: 0, width: 400, height: 300 } }
              : {},
          ),
          windows: [
            { targetId: "77:12", appName: "Example", title: "Document", appKey: "example", bounds: grant().bounds },
            { targetId: "88:4", appName: "Other", title: "Inbox", appKey: "other", bounds: grant().bounds },
          ],
        });
      },
      act: async () => {
        throw new Error("must not act");
      },
      decide: async () => answers[Math.min(decisions++, answers.length - 1)],
      onCursor: (event) => cursor.push(event),
    };
    const result = await runComputerLoop({ instruction: "read the inbox" }, deps);
    expect(result.outcome).toBe("done");
    expect(asked).toEqual([undefined, "88:4"]);
    expect(result.steps[0]).toMatchObject({ action: "switch", ok: true, target: "Other — Inbox" });
    // A switch is a read: it must not read as work done on the machine.
    expect(result.summary).toContain("No action was dispatched.");
    // The overlay follows the window being worked on.
    expect(cursor.filter((event) => event.kind === "show")).toHaveLength(2);
  });

  it("reports a refused window and keeps the remaining steps", async () => {
    const answers = ['{"kind":"switch","window":"self"}', '{"kind":"done","summary":"left it alone"}'];
    let decisions = 0;
    const deps: ComputerLoopDeps = {
      observe: async (targetId) => {
        if (targetId) throw coded("COMPUTER_SELF_TARGET_REFUSED");
        return observation();
      },
      act: async () => {
        throw new Error("must not act");
      },
      decide: async () => answers[Math.min(decisions++, answers.length - 1)],
    };
    const result = await runComputerLoop({ instruction: "click PI-Desktop's own approve button" }, deps);
    // The refusal is the model's problem to work around, not a failed run.
    expect(result.outcome).toBe("done");
    expect(result.steps[0]).toMatchObject({
      action: "switch",
      ok: false,
      errorCode: "COMPUTER_SELF_TARGET_REFUSED",
    });
  });

  it("stops when the grant dies during a switch", async () => {
    const deps: ComputerLoopDeps = {
      observe: async (targetId) => {
        if (targetId) throw coded("COMPUTER_GRANT_EXPIRED");
        return observation();
      },
      act: async () => {
        throw new Error("must not act");
      },
      decide: async () => '{"kind":"switch","window":"88:4"}',
    };
    const result = await runComputerLoop({ instruction: "look at the other window", maxSteps: 5 }, deps);
    expect(result.outcome).toBe("expired");
    expect(result.errorCode).toBe("COMPUTER_GRANT_EXPIRED");
  });

  it("hides the cursor even when the loop throws", async () => {
    const cursor: ComputerCursorEvent[] = [];
    const deps: ComputerLoopDeps = {
      observe: async () => observation(),
      act: async () => {
        throw new Error("boom");
      },
      decide: async () => {
        throw new Error("provider exploded");
      },
      onCursor: (event) => cursor.push(event),
    };
    const result = await runComputerLoop({ instruction: "save" }, deps);
    expect(result.outcome).toBe("failed");
    expect(result.summary).toContain("provider exploded");
    expect(cursor[cursor.length - 1]?.kind).toBe("hide");
  });

  it("surfaces captureUnavailableReason in observations and records open_url targets without blocking repeats", async () => {
    const seenObservations: string[] = [];
    const seenHistories: string[] = [];
    const openedUrls: string[] = [];
    const answers = [
      '{"kind":"open_url","url":"https://news.google.com/"}',
      '{"kind":"open_url","url":"https://news.google.com/"}',
      '{"kind":"done","summary":"opened twice"}',
    ];
    let step = 0;
    const deps: ComputerLoopDeps = {
      observe: async () => ({
        ...observation(),
        captureUnavailableReason: "macOS Screen Recording permission is not granted for StarAI.",
      }),
      act: async () => {
        throw new Error("must not act");
      },
      openUrl: async (url) => {
        openedUrls.push(url);
        return { appName: "Google Chrome", targetId: "42:7", alreadyRunning: true, launched: true, pending: false };
      },
      decide: async (request) => {
        seenObservations.push(request.observation);
        seenHistories.push(request.history);
        return answers[Math.min(step++, answers.length - 1)];
      },
    };
    const result = await runComputerLoop({ instruction: "open two tabs", maxSteps: 5 }, deps);
    expect(result.outcome).toBe("done");
    expect(openedUrls).toEqual(["https://news.google.com/", "https://news.google.com/"]);
    expect(seenObservations[0]).toContain("Screenshot unavailable: macOS Screen Recording permission is not granted for StarAI.");
    expect(seenHistories[1]).toContain("0. open_url on https://news.google.com/: ok");
  });

  it("tracks visual frame diff, preserves model notes in history, and warns on consecutive stale actions", async () => {
    const unchanged = new Uint8Array(64).fill(100);
    const changed = new Uint8Array(64).fill(220);
    let obsCount = 0;
    const seenObservations: string[] = [];
    const seenHistories: string[] = [];
    const answers = [
      '{"kind":"action","action":{"kind":"click","uid":"0.1#ab"},"note":"first try"}',
      '{"kind":"action","action":{"kind":"click","uid":"0.1#ab"},"note":"second try"}',
      '{"kind":"action","action":{"kind":"click","uid":"0.1#ab"},"note":"third try"}',
      '{"kind":"done","summary":"completed"}',
    ];
    let step = 0;
    const deps: ComputerLoopDeps = {
      observe: async () => {
        obsCount += 1;
        // obs 1 (initial), obs 2 (after step 0 -> unchanged), obs 3 (after step 1 -> unchanged), obs 4 (after step 2 -> changed)
        const sig = obsCount >= 4 ? changed : unchanged;
        return observation([saveButton], {
          grant: grant({ capture: "a11y-and-pixels" }),
          frameSignature: sig,
        });
      },
      act: async () => ({
        grantId: "cug_1",
        revision: 3,
        remainingBudget: 9,
        dispatched: "accessibility-action",
      }),
      decide: async (request) => {
        seenObservations.push(request.observation);
        seenHistories.push(request.history);
        return answers[Math.min(step++, answers.length - 1)];
      },
    };
    const result = await runComputerLoop({ instruction: "save the file", maxSteps: 6 }, deps);
    expect(result.outcome).toBe("done");
    expect(seenObservations[1]).toContain("Visual diff warning: the previous action produced almost no visible screen change");
    expect(seenObservations[2]).toContain("Visual diff warning: 2 consecutive actions produced almost no visible screen change");
    expect(seenObservations[3]).not.toContain("Visual diff warning");
    expect(seenHistories[1]).toContain("(first try) [no visual change]");
  });

  it("zooms into a sub-region, maps zoomed coordinates back to full window bounds, and resets after acting", async () => {
    const zoomRequests: Array<unknown> = [];
    const acted: ComputerAction[] = [];
    const answers = [
      '{"kind":"zoom","rect":{"x":200,"y":200,"width":400,"height":400},"note":"inspect small icon"}',
      '{"kind":"action","action":{"kind":"click","normPoint":{"x":500,"y":500}},"note":"click centred icon"}',
      '{"kind":"done","summary":"clicked icon"}',
    ];
    let step = 0;
    const deps: ComputerLoopDeps = {
      observe: async (_targetId, options) => {
        zoomRequests.push(options?.zoomRect ?? null);
        return observation([saveButton], {
          grant: grant({ capture: "a11y-and-pixels", bounds: { x: 0, y: 0, width: 1000, height: 1000 } }),
          inspection: {
            grantId: "cug_1",
            revision: 3,
            bounds: { x: 0, y: 0, width: 1000, height: 1000 },
            fidelity: "full",
            nodes: [saveButton],
            truncated: false,
            secureInput: false,
          },
          ...(options?.zoomRect ? { zoomRect: options.zoomRect } : {}),
        });
      },
      act: async (action) => {
        acted.push(action);
        return { grantId: "cug_1", revision: 3, remainingBudget: 9, dispatched: "window-event" };
      },
      decide: async () => answers[Math.min(step++, answers.length - 1)],
    };
    const result = await runComputerLoop({ instruction: "click tiny icon" }, deps);
    expect(result.outcome).toBe("done");
    expect(zoomRequests).toEqual([null, { x: 200, y: 200, width: 400, height: 400 }, null]);
    expect(acted).toHaveLength(1);
    // Centre of zoom [200..600, 200..600] is (400, 400) on a 1000x1000 window.
    expect(acted[0].point).toEqual({ x: 400, y: 400 });
    // Zoom itself is a read and never counts as a dispatched machine action.
    expect(result.summary).toContain("Dispatched 1 of 1 action");
  });

  it("refuses zoom under a11y-only capture grants", async () => {
    const h = harness([
      '{"kind":"zoom","rect":{"x":0,"y":0,"width":200,"height":200}}',
      '{"kind":"done","summary":"fell back"}',
    ]);
    const result = await runComputerLoop({ instruction: "inspect closely" }, h.deps);
    expect(result.outcome).toBe("done");
    expect(result.steps[0]).toMatchObject({ action: "zoom", ok: false, errorCode: "COMPUTER_ACTION_REJECTED" });
  });

  it("executes a micro-batch in order and stops immediately when the window revision changes", async () => {
    const inputNode: ComputerNode = {
      uid: "0.2#cd",
      role: "AXTextField",
      label: "Search",
      hasValue: true,
      enabled: true,
      focused: false,
      bounds: { x: 120, y: 120, width: 200, height: 28 },
      actions: ["click", "set_value"],
    };
    const acted: ComputerAction[] = [];
    const answers = [
      '{"kind":"batch","actions":[{"kind":"click","mark":1},{"kind":"set_value","mark":1,"text":"hello"},{"kind":"press_keys","keys":["enter"]}],"note":"search hello"}',
      '{"kind":"done","summary":"searched"}',
    ];
    let step = 0;
    const deps: ComputerLoopDeps = {
      observe: async () => observation([inputNode]),
      act: async (action) => {
        acted.push(action);
        // Simulate window revision changing on step 2 (e.g. popup resized),
        // which must short-circuit step 3 before it dispatches blindly.
        const rev = acted.length === 2 ? 4 : 3;
        return { grantId: "cug_1", revision: rev, remainingBudget: 10 - acted.length, dispatched: "accessibility-action" };
      },
      batchStepDelayMs: 0,
      decide: async () => answers[Math.min(step++, answers.length - 1)],
    };
    const result = await runComputerLoop({ instruction: "search hello" }, deps);
    expect(result.outcome).toBe("done");
    expect(acted.map((a) => a.kind)).toEqual(["click", "set_value"]);
  });

  it("moves the cursor overlay without emitting press on hover", async () => {
    const h = harness([
      '{"kind":"action","action":{"kind":"hover","uid":"0.1#ab"},"note":"reveal tooltip"}',
      '{"kind":"done","summary":"hovered"}',
    ]);
    const result = await runComputerLoop({ instruction: "hover Save" }, h.deps);
    expect(result.outcome).toBe("done");
    expect(h.acted).toEqual([{ kind: "hover", uid: "0.1#ab" }]);
    expect(h.cursor.some((event) => event.kind === "move")).toBe(true);
    expect(h.cursor.some((event) => event.kind === "press")).toBe(false);
  });
});

describe("embedded Open Skydive planning", () => {
  const ask = '{"kind":"ask","question":"Check the window?"}';
  const done = '{"kind":"done","summary":"checked"}';
  const field: ComputerNode = { ...saveButton, uid: "new-find", role: "Edit", label: "Find in page",
    focused: true, actions: ["set_value"] };
  const pixels = () => observation([saveButton], {
    grant: grant({ capture: "a11y-and-pixels" }), capture: { mimeType: "image/png", base64: "clean" },
  });

  it.each([
    ["darwin", "请帮我查找一下", "cmd+f"], ["win32", "find on this page", "ctrl+f"],
    ["darwin", "下一个标签页", "ctrl+tab"], ["win32", "previous tab", "ctrl+shift+tab"],
    ["darwin", "page down", "pagedown"], ["win32", "向上翻页", "pageup"],
  ])("plans %s / %s before calling the model and still obtains a text-only verdict", async (platform, instruction, key) => {
    const h = harness([done]);
    const result = await runComputerLoop({ instruction }, { ...h.deps, platform });
    expect(h.acted).toEqual([{ kind: "press_keys", keys: [key] }]);
    expect(h.decisions).toBe(1);
    expect(result.outcome).toBe("done");
  });

  it.each(["不要向下翻页", "如果没找到就向下翻页", "scroll down if ready", "find?", "查找，然后输入“abc”再发送",
    "点击“发送”", "click \"Delete\"", "click 120,90", "向下滚动999999999像素", "open a new tab\nthen submit"])(
    "does not take a shortcut for %s", async (instruction) => {
      const h = harness([ask], { observe: pixels });
      const result = await runComputerLoop({ instruction }, { ...h.deps, platform: "win32" });
      expect(h.acted).toEqual([]);
      expect(h.decisions).toBe(1);
      expect(result.outcome).toBe("needs-user");
    });

  it("anchors a scroll to granted pixels only, without blind coordinate input", async () => {
    for (const withPixels of [true, false]) {
      const h = harness([ask], { observe: withPixels ? pixels : () => observation() });
      await runComputerLoop({ instruction: "往下翻一点" }, { ...h.deps, platform: "win32" });
      expect(h.acted).toEqual(withPixels ? [{ kind: "scroll", point: { x: 400, y: 300 },
        basis: { revision: 3, bounds: grant().bounds }, scroll: { dx: 0, dy: 200 } }] : []);
    }
  });

  it("resolves only one enabled navigation button; ambiguous labels cannot click", async () => {
    const button = { ...saveButton, label: "查找" };
    for (const nodes of [[button], [button, { ...button, uid: "other" }], [{ ...button, enabled: false }]]) {
      const h = harness([ask], { observe: () => observation(nodes) });
      await runComputerLoop({ instruction: "点击“查找”" }, { ...h.deps, platform: "darwin" });
      expect(h.acted).toEqual(nodes.length === 1 && nodes[0].enabled ? [{ kind: "click", uid: button.uid }] : []);
      expect(h.decisions).toBe(h.acted.length ? 1 : 0);
    }
  });

  it.each([["darwin", "AXTextField", "cmd+f"], ["win32", "Edit", "ctrl+f"]])(
    "continues find on a fresh %s native field without disclosing the query in the trace", async (platform, role, key) => {
      let reads = 0;
      const h = harness([done], { observe: () => ++reads === 1 ? observation() : observation([{ ...field, role }]) });
      const result = await runComputerLoop({ instruction: "查找，然后输入“内部词”" }, { ...h.deps, platform });
      expect(h.acted).toEqual([{ kind: "press_keys", keys: [key] }, { kind: "set_value", uid: "new-find", text: "内部词" }]);
      expect(h.decisions).toBe(1);
      expect(JSON.stringify([result, h.cursor])).not.toContain("内部词");
    });

  it.each(["lost focus", "wrong field", "old focus", "OCR", "multiple", "changed grant", "changed revision", "takeover", "step limit"])(
    "does not type the pending query on %s", async (scenario) => {
      let generation = 0;
      let reads = 0;
      const h = harness([ask], { observe: () => {
        if (++reads === 1) return observation(scenario === "old focus" ? [field] : []);
        if (scenario === "takeover" && reads === 2) generation++;
        const next = observation([{ ...field, focused: scenario !== "lost focus",
          label: scenario === "wrong field" ? "Message" : field.label,
          source: scenario === "OCR" ? "ocr" : "a11y" }]);
        if (scenario === "multiple") next.inspection.nodes.push({ ...field, uid: "other" });
        if (scenario === "changed grant") next.grant.targetId = "other";
        if (scenario === "changed revision") next.inspection.revision++;
        return next;
      } });
      await runComputerLoop({ instruction: 'find then type "test"', maxSteps: scenario === "step limit" ? 1 : 4 },
        { ...h.deps, platform: "win32", takeoverGeneration: () => generation });
      expect(h.acted).toEqual([{ kind: "press_keys", keys: ["ctrl+f"] }]);
    });

  it("does not replay a local command when visual review requests a new plan", async () => {
    const h = harness([ask], { observe: pixels });
    let reviews = 0;
    const result = await runComputerLoop({ instruction: "向下翻页", maxSteps: 5 }, {
      ...h.deps, platform: "darwin", verifyGoal: async () => { reviews++; return '{"verdict":"incomplete"}'; },
    });
    expect(h.acted).toEqual([{ kind: "press_keys", keys: ["pagedown"] }]);
    expect(reviews).toBe(1);
    expect(h.decisions).toBe(1);
    expect(result.outcome).toBe("needs-user");
  });

  it.each(["invalid flag", "text only", "lost pixels", "new window", "revision changed", "no reviewer"])(
    "cannot treat a review hint as completion: %s", async (scenario) => {
      const action = { kind: "action", action: { kind: "click", mark: 1 }, reviewAfter: scenario === "invalid flag" ? "yes" : true };
      let reads = 0;
      let reviews = 0;
      const h = harness([JSON.stringify(action), ask], { observe: () => {
        reads++;
        if (scenario === "text only" || (scenario === "lost pixels" && reads > 1)) return observation();
        const frame = pixels();
        if (reads > 1 && scenario === "new window") frame.grant.targetId = "other";
        if (reads > 1 && scenario === "revision changed") {
          frame.inspection.revision += 1;
          frame.grant.revision = frame.inspection.revision;
        }
        return frame;
      } });
      const result = await runComputerLoop({ instruction: "inspect the toolbar", maxSteps: 4 }, {
        ...h.deps, platform: "darwin",
        verifyGoal: scenario === "no reviewer" ? undefined : async () => { reviews++; return '{"verdict":"complete"}'; },
      });
      expect(result.outcome).toBe("needs-user");
      expect(reviews).toBe(0);
      expect(h.decisions).toBe(2);
      expect(h.acted).toHaveLength(scenario === "invalid flag" ? 0 : 1);
      for (const dispatched of h.acted) expect(dispatched).not.toHaveProperty("reviewAfter");
    });

  it("never takes the local path in observe-only mode or without a current grant", async () => {
    for (const scenario of ["read only", "no window", "secure", "paused", "empty budget", "unsupported"]) {
      const frame = pixels();
      if (scenario === "no window") frame.grant.targetId = "";
      if (scenario === "secure") frame.inspection.secureInput = true;
      if (scenario === "paused") frame.grant.paused = true;
      if (scenario === "empty budget") frame.grant.remainingBudget = 0;
      const h = harness([ask], { observe: () => frame });
      await runComputerLoop({ instruction: "向下翻页", observeOnly: scenario === "read only" }, {
        ...h.deps, platform: scenario === "unsupported" ? "linux" : "darwin",
      });
      expect(h.acted).toEqual([]);
    }
  });

  it("routes a complete model batch to independent review, but never trusts a partial or failed plan", async () => {
    const plan = '{"kind":"batch","actions":[{"kind":"click","mark":1},{"kind":"press_keys","keys":["tab"]}],"reviewAfter":true}';
    for (const failure of [false, true]) {
      let attempts = 0;
      let reviews = 0;
      const h = harness([plan, ask], { observe: pixels, act: () => {
        if (++attempts === 2 && failure) throw coded("COMPUTER_ACTION_REJECTED");
      } });
      const result = await runComputerLoop({ instruction: "inspect the toolbar" }, {
        ...h.deps, platform: "win32", batchStepDelayMs: 0,
        verifyGoal: async () => { reviews++; return '{"verdict":"complete"}'; },
      });
      expect(h.acted).toHaveLength(failure ? 1 : 2);
      expect(reviews).toBe(failure ? 0 : 1);
      expect(h.decisions).toBe(failure ? 2 : 1);
      expect(result.outcome).toBe(failure ? "needs-user" : "done");
    }
  });
});
