import { describe, expect, it, vi } from "vitest";
import { runComputerLoop, type ComputerLoopDeps } from "./loop.js";
import type { Observation } from "./prompt.js";

const bounds = { x: -600, y: 20, width: 600, height: 400 };
function frame(level = 0): Observation {
  return {
    grant: {
      grantId: "grant", targetId: "target", targetLabel: "Window", appKey: "test", sessionId: "session",
      revision: 1, scope: "desktop", inputPolicy: "autonomous-in-scope", capture: "a11y-and-pixels",
      remainingBudget: 5, createdAt: "now", expiresAt: "later", state: "active", bounds,
    },
    inspection: {
      grantId: "grant", revision: 1, bounds, secureInput: false, fidelity: "full", truncated: false,
      nodes: [{ uid: "first", role: "button", label: "Save", value: "private-value", hasValue: true,
        enabled: true, focused: false, actions: ["click"], bounds: { x: -310, y: 210, width: 20, height: 20 } }],
    },
    capture: { base64: `pixels-${level}`, mimeType: "image/png" },
    frameSignature: new Uint8Array(64).fill(level),
  };
}
const done = JSON.stringify({ kind: "done", summary: "planner-claim" });
const click = JSON.stringify({ kind: "action", action: { kind: "click", label: "Save" } });
const point = JSON.stringify({ kind: "click", normPoint: { x: 500, y: 500 } });
const again = `{"kind":"batch","actions":[${point},{"kind":"press_keys","keys":["enter"]}]}`;
const ask = JSON.stringify({ kind: "ask", question: "Which file?" });
const verified = '{"verdict":"complete"}';
const incomplete = '{"verdict":"incomplete"}';

function run(answers: string[], frames: Observation[], reviews?: string[], maxSteps = 8) {
  const observe = vi.fn(async () => frames.shift() ?? frame());
  const act = vi.fn(async () => ({ grantId: "grant", revision: 1, remainingBudget: 4, dispatched: "window-event" as const }));
  const decide = vi.fn<ComputerLoopDeps["decide"]>(async () => answers.shift() ?? ask);
  const verifyGoal = vi.fn(async () => reviews?.shift() ?? "");
  const wait = vi.fn(async () => {});
  const result = runComputerLoop({ instruction: "Save the file", maxSteps }, {
    observe, act, decide, wait, ...(reviews ? { verifyGoal } : {}),
  });
  return { result, verifyGoal, decide, observe, wait, act };
}

describe("visual completion review", () => {
  it("keeps single-model mode free of review reads and calls", async () => {
    const h = run([done], [frame()]);
    expect((await h.result).outcome).toBe("done");
    expect(h.observe).toHaveBeenCalledTimes(1);
    expect(h.verifyGoal).not.toHaveBeenCalled();
  });

  it("checks a fresh frame without the planner's claim or element values", async () => {
    const h = run([done], [frame(), frame(50)], [verified]);
    const result = await h.result;
    expect(result.outcome).toBe("done");
    expect(result.summary).toContain("No action was dispatched");
    expect(h.verifyGoal).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(h.verifyGoal.mock.calls);
    expect(sent).toContain("pixels-50");
    expect(sent).not.toMatch(/planner-claim|private-value|pixels-0/);
    expect(h.act).not.toHaveBeenCalled();
  });

  it("replans once after a visible contradiction and counts only actual input", async () => {
    const h = run([done, click, done], [frame(), frame(), frame(), frame(100), frame(100)], [incomplete, verified]);
    const result = await h.result;
    expect(result.outcome).toBe("done");
    expect(h.act).toHaveBeenCalledTimes(1);
    expect(h.verifyGoal).toHaveBeenCalledTimes(2);
    expect(h.decide.mock.calls[1][0].history).toContain("incomplete");
    expect(result.summary).toContain("Dispatched 1 of 1 action");
  });

  it("limits negative reviews even without a user step cap", async () => {
    const h = run([done, done, click], [], [incomplete, incomplete]);
    const result = await h.result;
    expect(result.outcome).toBe("needs-user");
    expect(result.summary).not.toContain("planner-claim");
    expect(h.verifyGoal).toHaveBeenCalledTimes(2);
    expect(h.act).not.toHaveBeenCalled();
  });

  it("counts interrupted review requests against the two-call limit", async () => {
    let generation = 0;
    const verifyGoal = vi.fn(async () => {
      if (generation < 2) generation += 1;
      return verified;
    });
    const result = await runComputerLoop({ instruction: "Save" }, {
      observe: async () => frame(), decide: async () => done, act: vi.fn(),
      takeoverGeneration: () => generation, verifyGoal,
    });
    expect(verifyGoal).toHaveBeenCalledTimes(2);
    expect(result.outcome).toBe("needs-user");
  });

  it("discards the review capture if the user took over while it was being read", async () => {
    let generation = 0;
    const verifyGoal = vi.fn(async () => verified);
    const result = await runComputerLoop({ instruction: "Save" }, {
      observe: async (_target, options) => {
        if (options?.forReview) generation += 1;
        return frame();
      },
      decide: async () => generation === 0 ? done : ask, act: vi.fn(),
      takeoverGeneration: () => generation, verifyGoal,
    });
    expect(result.outcome).toBe("needs-user");
    expect(verifyGoal).not.toHaveBeenCalled();
  });

  it("charges a replan against maxSteps", async () => {
    const h = run([done, click], [], [incomplete], 1);
    expect((await h.result).outcome).toBe("step-limit");
    expect(h.act).not.toHaveBeenCalled();
  });

  it.each(['{"verdict":"unknown"}', 'yes', '{"verdict":"complete","action":"click"}',
    '{"kind":"action","action":{"kind":"click","mark":1}}', 'prefix {"verdict":"complete"}'])
  ("never interprets a review as an instruction: %s", async (answer) => {
    const h = run([done, click], [], [answer]);
    expect((await h.result).outcome).toBe("needs-user");
    expect(h.act).not.toHaveBeenCalled();
    expect(h.decide).toHaveBeenCalledTimes(1);
  });

  it.each(["rebound", "resized", "secure", "no image", "accessibility only", "changed session", "zoom"])
  ("does not export a review frame after %s", async (event) => {
    const fresh = frame();
    if (event === "rebound") fresh.grant.targetId = "different";
    if (event === "resized") fresh.inspection.revision += 1;
    if (event === "secure") fresh.inspection.secureInput = true;
    if (event === "no image") delete fresh.capture;
    if (event === "accessibility only") fresh.grant.capture = "a11y-only";
    if (event === "changed session") fresh.grant.sessionId = "other";
    if (event === "zoom") fresh.zoomRect = { x: 0, y: 0, width: 200, height: 200 };
    const h = run([done], [frame(), fresh], [verified]);
    expect((await h.result).outcome).toBe("needs-user");
    expect(h.verifyGoal).not.toHaveBeenCalled();
  });
});

describe("post-click visual feedback", () => {
  it("settles a delayed UI locally before paying for the next decision", async () => {
    const h = run([click, done], [frame(), frame(), frame(100)]);
    const result = await h.result;
    expect(h.wait).toHaveBeenCalledTimes(1);
    expect(h.decide).toHaveBeenCalledTimes(2);
    expect(h.decide.mock.calls[1][0].capture?.base64).toBe("pixels-100");
    expect(result.steps[0].visualChange).toBe(1);
  });

  it("blocks a stale repeat even when the planner switches from label to coordinates in a batch", async () => {
    const h = run([click, again, ask], []);
    const result = await h.result;
    expect(h.act).toHaveBeenCalledTimes(1);
    expect(result.steps[1]).toMatchObject({ ok: false, errorCode: "COMPUTER_ACTION_REJECTED" });
    expect(h.decide.mock.calls[2][0].history).toContain("repeat");
  });

  it("interrupts a batch before a second click with no new evidence", async () => {
    const batch = `{"kind":"batch","actions":[${point},${point},{"kind":"press_keys","keys":["enter"]}]}`;
    const h = run([batch, ask], []);
    await h.result;
    expect(h.act).toHaveBeenCalledTimes(1);
  });

  it("does not erase stalled targets on an unchanged wait or a refused retry", async () => {
    const h = run([click, '{"kind":"wait","ms":300}', click, click], []);
    expect((await h.result).outcome).toBe("failed");
    expect(h.act).toHaveBeenCalledTimes(1);
  });

  it("does not compare pixels across window revisions", async () => {
    const resized = frame();
    resized.inspection.revision = resized.grant.revision = 2;
    const h = run([click, click, done], [frame(), resized, frame()]);
    expect((await h.result).outcome).toBe("done");
    expect(h.act).toHaveBeenCalledTimes(2);
    expect(h.wait).not.toHaveBeenCalled();
  });

  it("allows an alternative target or a changed screen", async () => {
    const other = JSON.stringify({ kind: "action", action: { kind: "click", point: { x: 30, y: 20 } } });
    const h = run([click, other, click, done], [frame(), frame(), frame(), frame(80), frame(120)]);
    expect((await h.result).outcome).toBe("done");
    expect(h.act).toHaveBeenCalledTimes(3);
  });
});
