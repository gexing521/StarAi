/**
 * The `Computer` tool handler's refusals and its automatic grant, against the
 * real module.
 *
 * Every case here is something the agent could plausibly try, and each one has
 * to fail with its own code rather than silently acting: a disabled feature, an
 * unavailable conversation model, a grant that belongs to another session, and a user
 * Stop the agent tries to walk back (ADR 0344). The overlay is asserted to stay
 * closed in those cases, because a drawn cursor with no authority behind it is
 * a lie to the user.
 */
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import test from "node:test";

const { build } = createRequire(new URL("../../../packages/agent-runtime/package.json", import.meta.url))(
  "esbuild",
);

async function loadService(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "pi-computer-use-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outfile = join(root, "service.mjs");
  // Electron cannot be imported by a plain Node test, and the capture module
  // pulls it in. Aliasing it to a stub keeps the production code unchanged and
  // still proves the handler's own paths: no case here reaches capture, which
  // every case injects anyway.
  const stub = join(root, "electron-stub.mjs");
  await writeFile(stub, "export const desktopCapturer = { getSources: async () => [] };\nexport const systemPreferences = { getMediaAccessStatus: () => \"not-determined\" };\n");
  // The provider call is injected in every case here, so the runtime package —
  // and the HTTP stack behind it — is stubbed rather than bundled.
  const runtimeStub = join(root, "runtime-stub.mjs");
  await writeFile(runtimeStub, "export async function completeOneShot() { throw new Error('not injected'); }\n");
  await build({
    entryPoints: [fileURLToPath(new URL("../electron/main/computer-use/service.ts", import.meta.url))],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    alias: { electron: stub, "@pi-desktop/agent-runtime": runtimeStub },
  });
  return import(pathToFileURL(outfile).href);
}

function grantFixture(overrides = {}) {
  return {
    grantId: "cug_1",
    revision: 1,
    scope: "desktop",
    targetId: "77:12",
    targetLabel: "Example",
    appKey: "example",
    bounds: { x: 0, y: 0, width: 100, height: 100 },
    inputPolicy: "autonomous-in-scope",
    capture: "a11y-only",
    remainingBudget: 5,
    sessionId: "session-1",
    createdAt: "2026-11-04T00:00:00.000Z",
    expiresAt: "2026-11-04T00:15:00.000Z",
    state: "active",
    ...overrides,
  };
}

function harness(overrides = {}) {
  const calls = [];
  const log = [];
  const cursor = [];
  const settings = overrides.settings ?? {
    computerUse: { enabled: true, model: { providerId: "p1", modelId: "ui" } },
  };
  // `??` would swallow an explicit null, which is exactly the case where the
  // handler has to mint a grant of its own.
  const grant = "grant" in overrides ? overrides.grant : grantFixture();
  let current = grant;
  const host = {
    call: async (method, params) => {
      calls.push(method);
      log.push({ method, params });
      if (method === "settings.get") return settings;
      if (method === "computer.grantDescribe") return { grant: current };
      if (method === "computer.grantCreate") {
        if (overrides.grantCreate) {
          current = await overrides.grantCreate(params);
          return current;
        }
        current = grantFixture({
          grantId: "cug_auto",
          capture: params?.capture ?? "a11y-and-pixels",
          remainingBudget: typeof params?.actionBudget === "number" ? params.actionBudget : null,
        });
        return current;
      }
      if (method === "computer.grantRevoke") {
        const had = Boolean(current);
        current = null;
        return { revoked: had };
      }
      if (method === "computer.listTargets") {
        return {
          targets: [
            { targetId: "77:12", appName: "Example", title: "Document", appKey: "example", bounds: current.bounds },
            { targetId: "88:4", appName: "Other", title: "Inbox", appKey: "other", bounds: current.bounds },
          ],
        };
      }
      if (method === "computer.ocr" && overrides.ocr) return overrides.ocr(params);
      if (method === "computer.inspect") {
        return {
          grantId: current?.grantId,
          revision: 1,
          bounds: current?.bounds,
          fidelity: "full",
          nodes: [
            {
              uid: "0.1#ab",
              role: "AXButton",
              label: "Save",
              hasValue: false,
              enabled: true,
              focused: false,
              bounds: { x: 10, y: 10, width: 40, height: 20 },
              actions: ["click"],
            },
          ],
          truncated: false,
          secureInput: false,
        };
      }
      if (method === "computer.act") {
        return { grantId: current.grantId, revision: 1, remainingBudget: 4, dispatched: "accessibility-action" };
      }
      if (method === "providers.get") return { provider: { id: "p1", name: "P", enabled: true, authKind: "none" } };
      throw new Error(`unexpected host call ${method} ${JSON.stringify(params)}`);
    },
  };
  return { calls, log, cursor, host, grant, settings };
}

function deps(h, overrides = {}) {
  return {
    getHost: () => h.host,
    overlay: { apply: (event) => h.cursor.push(event) },
    resolveProvider: async () => ({
      id: "p1",
      name: "P",
      modelId: "ui",
      supportsVision: true,
      apiKey: "",
      supportsReasoning: false,
      supportedThinkingLevels: ["off"],
    }),
    capture: async () => undefined,
    complete: async () => ({ text: '{"kind":"done","summary":"nothing to do"}' }),
    ...overrides,
  };
}

const input = (args = { instruction: "open preferences" }) => ({
  sessionId: "session-1",
  toolCallId: "call-1",
  args,
  signal: new AbortController().signal,
});

test("visual review follows the current model, never the legacy binding, with only the goal and a fresh frame", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  for (const scenario of ["success", "stopped", "permission", "changed", "error", "late", "text-only", "disabled"]) {
    const controller = new AbortController();
    const settings = { computerUse: {
      enabled: true, model: { providerId: "legacy", modelId: "unused" },
      defaultCapture: scenario === "permission" ? "a11y-only" : "a11y-and-pixels",
    } };
    const h = harness({ settings, grant: grantFixture({ capture: settings.computerUse.defaultCapture }) });
    const active = { id: "current-provider", modelId: "current-model", supportsVision: scenario !== "text-only" };
    const resolutions = [];
    const calls = [];
    const frames = [];
    const tool = createComputerUseTool(deps(h, {
      resolveProvider: async (sessionId) => {
        resolutions.push(sessionId);
        return active;
      },
      capture: async ({ nodes, enrichNodes, targetId }) => {
        frames.push({ annotated: !!nodes, scan: !!enrichNodes, targetId });
        if (!nodes && scenario === "changed") settings.computerUse.defaultCapture = "a11y-only";
        if (!nodes && scenario === "disabled") settings.computerUse.enabled = false;
        return { mimeType: "image/png", base64: nodes ? "annotated" : "fresh-clean-image" };
      },
      complete: async (provider, context, thinking, options) => {
        calls.push({ provider, context, thinking, options });
        if (calls.length === 1) return { text: '{"kind":"done","summary":"planner-claim"}' };
        if (scenario === "stopped") controller.abort();
        if (scenario === "late") h.grant.revision += 1;
        if (scenario === "error") throw new Error("private-provider-response");
        return { text: '{"verdict":"complete"}' };
      },
    }));
    const result = await tool({ ...input(), signal: controller.signal });
    if (scenario === "stopped") {
      assert.equal(result.errorCode, "TURN_ABORTED");
      assert.ok(calls[1].options.signal.aborted);
    } else {
      const accepted = ["success", "text-only", "permission"].includes(scenario);
      assert.equal(result.content.outcome, accepted ? "done" : "needs-user", scenario);
      if (!accepted) assert.doesNotMatch(JSON.stringify(result), /private-provider-response|planner-claim/);
    }
    assert.deepEqual(resolutions, ["session-1"]);
    assert.equal(calls[0].provider, active);
    const skipped = ["permission", "changed", "disabled", "text-only"].includes(scenario);
    assert.equal(calls.length, skipped ? 1 : 2, scenario);
    if (scenario === "success") {
      assert.equal(calls[1].provider, active);
      assert.notEqual(calls[0].context.systemPrompt, calls[1].context.systemPrompt);
      assert.deepEqual(calls[1].context.messages[0].content, [
        { type: "text", text: JSON.stringify({ goal: "open preferences" }) },
        { type: "image", mimeType: "image/png", data: "fresh-clean-image" },
      ]);
      assert.equal(calls[1].context.tools, undefined);
      assert.equal(calls[1].options.maxTransientRetries, 0);
      assert.equal(calls[1].options.maxRateLimitRetries, 0);
      assert.deepEqual(frames.at(-1), { annotated: false, scan: false, targetId: h.grant.targetId });
    }
    if (scenario === "permission" || scenario === "text-only") {
      assert.deepEqual(frames, []);
      assert.equal(typeof calls[0].context.messages[0].content, "string");
    }
    assert.ok(!h.calls.includes("computer.act"));
    assert.ok(h.calls.includes("computer.grantRevoke"));
  }
});

test("takeover during the final Host check cancels the pending visual review", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const { createComputerTakeoverController } = await import("../electron/main/computer-use/takeover.ts");
  const takeover = createComputerTakeoverController();
  const h = harness({ grant: grantFixture({ capture: "a11y-and-pixels" }) });
  const hostCall = h.host.call;
  let cleanFrame = false;
  let reviews = 0;
  h.host.call = async (method, params) => {
    if (method === "settings.get" && cleanFrame && !takeover.generation()) {
      takeover.setPaused(true);
      takeover.setPaused(false);
    }
    return hostCall(method, params);
  };
  const tool = createComputerUseTool(deps(h, {
    takeover,
    capture: async ({ nodes }) => {
      cleanFrame = !nodes;
      return { mimeType: "image/png", base64: "frame" };
    },
    complete: async (_provider, _context, _thinking, options) => {
      if (options.jsonObject) {
        reviews += 1;
        return { text: '{"verdict":"complete"}' };
      }
      return { text: takeover.generation() ? '{"kind":"ask","question":"Continue?"}' : '{"kind":"done","summary":"Ready"}' };
    },
  }));
  const result = await tool(input());
  assert.equal(takeover.generation(), 1);
  assert.equal(result.content.outcome, "needs-user");
  assert.equal(reviews, 0);
});

test("Computer rechecks text with local OCR before dispatching the original point", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  for (const scenario of ["stable", "moved", "unavailable", "stopped"]) {
    const controller = new AbortController();
    let scans = 0;
    let decisions = 0;
    const h = harness({
      grant: grantFixture({ capture: "a11y-and-pixels", bounds: { x: -800, y: 100, width: 800, height: 600 } }),
      ocr: () => {
        scans += 1;
        if (scans === 2 && scenario === "stopped") controller.abort();
        if (scans === 2 && scenario === "unavailable") throw new Error("OCR offline");
        const x = scans === 2 && scenario === "moved" ? 0.7 : 0.5;
        return { boxes: [{ text: "保存", bounds: { x, y: 0.5, width: 0.1, height: 0.1 } }] };
      },
    });
    const tool = createComputerUseTool(deps(h, {
      capture: async ({ enrichNodes }) => {
        await enrichNodes("clean");
        return { mimeType: "image/png", base64: "annotated" };
      },
      complete: async () => ({ text: ++decisions === 1
        ? '{"kind":"action","action":{"kind":"click","label":"保存"}}'
        : '{"kind":"done","summary":"finished"}' }),
    }));
    await tool({ ...input({ instruction: "click save", maxSteps: 1 }), signal: controller.signal });
    assert.ok(scans >= 2, scenario);
    assert.equal(decisions, 1, "the verification frame does not go to a model");
    const actions = h.log.filter(({ method }) => method === "computer.act");
    assert.equal(actions.length, scenario === "stable" ? 1 : 0, scenario);
    if (scenario === "stable") {
      assert.deepEqual(actions[0].params.action, {
        kind: "click", point: { x: 440, y: 330 }, basis: { revision: 1, bounds: h.grant.bounds },
      });
      assert.equal(h.calls.slice(0, h.calls.indexOf("computer.act")).filter((m) => m === "computer.ocr").length, 2);
    }
    assert.equal(h.cursor.at(-1).kind, "hide");
  }
});

test("embedded planning dispatches a shortcut before the only model request, a fresh visual review", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness({ grant: grantFixture({ capture: "a11y-and-pixels" }) });
  const requests = [];
  const tool = createComputerUseTool(deps(h, {
    readCapabilities: async () => ({ platform: "win32", backend: "windows-uia" }),
    capture: async ({ nodes }) => ({ mimeType: "image/png", base64: nodes ? "annotated" : "clean" }),
    complete: async (_provider, context, _thinking, options) => {
      const review = context.systemPrompt.includes("read-only visual outcome reviewer");
      requests.push([review ? "review" : "plan", h.calls.includes("computer.act")]);
      if (review) {
        assert.equal(context.messages[0].content[1].data, "clean");
        assert.equal(options.onText, undefined);
        return { text: '{"verdict":"complete"}' };
      }
      return { text: h.calls.includes("computer.act") ? '{"kind":"done","summary":"found"}'
        : '{"kind":"action","action":{"kind":"press_keys","keys":["pagedown"]}}' };
    },
  }));
  const result = await tool(input({ instruction: "请向下翻页", maxSteps: 3 }));
  assert.equal(result.content.outcome, "done");
  assert.deepEqual(requests, [["review", true]]);
  assert.deepEqual(h.log.filter(e => e.method === "computer.act").map(e => e.params), [{
    grantId: "cug_1", sessionId: "session-1", expectedRevision: 1, action: { kind: "press_keys", keys: ["pagedown"] },
  }]);
  assert.equal(h.calls.at(-1), "computer.grantRevoke");
});

test("streamed candidate moves only the overlay before completion; replacement, Stop and late text cannot click", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  for (const scenario of ["valid", "replacement", "stop", "malformed"]) {
    const h = harness();
    const controller = new AbortController();
    const prefix = '{"kind":"batch","actions":[{"kind":"click","mark":1},';
    const full = `${prefix}{"kind":"press_keys","keys":["tab"]}]}`;
    let during, late;
    const tool = createComputerUseTool(deps(h, { complete: async (_provider, _context, _level, options) => {
      late = options.onText;
      late?.(prefix.slice(0, -2));
      late?.(prefix);
      late?.(prefix);
      during = { cursor: h.cursor.map(e => e.kind), acted: h.calls.includes("computer.act") };
      if (scenario === "stop") controller.abort();
      if (scenario === "replacement") return { text: '{"kind":"ask","question":"Which file?"}' };
      return { text: scenario === "malformed" ? `${prefix}{"kind":"unsafe"}]}` : full };
    } }));
    const result = await tool({ ...input({ instruction: "inspect the toolbar and choose", maxSteps: 1 }), signal: controller.signal });
    assert.deepEqual(during, { cursor: ["show", "move"], acted: false }, scenario);
    const actions = h.log.filter(e => e.method === "computer.act");
    assert.equal(actions.length, scenario === "valid" ? 1 : 0, scenario);
    if (scenario === "valid") assert.deepEqual(actions[0].params.action, { kind: "click", uid: "0.1#ab" });
    if (scenario === "stop") assert.equal(result.errorCode, "TURN_ABORTED");
    const final = h.cursor.length;
    late?.(full);
    assert.equal(h.cursor.length, final);
    assert.equal(h.cursor.at(-1).kind, "hide");
  }
});

test("takeover aborts only the old planner request and ignores its late candidate", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const { createComputerTakeoverController } = await import("../electron/main/computer-use/takeover.ts");
  const h = harness();
  const takeover = createComputerTakeoverController();
  const signals = [];
  const handler = createComputerUseTool(deps(h, { takeover, complete: async (_provider, _context, _level, options) => {
    signals.push(options.signal);
    if (signals.length > 1) return { text: '{"kind":"ask","question":"Continue?"}' };
    takeover.setPaused(true);
    takeover.setPaused(false);
    options.onText?.('{"kind":"action","action":{"kind":"click","mark":1}}');
    options.signal.throwIfAborted();
    return { text: '{"kind":"done","summary":"stale"}' };
  } }));
  const result = await handler(input());
  assert.equal(result.content.outcome, "needs-user");
  assert.deepEqual(signals.map(signal => signal.aborted), [true, false]);
  assert.equal(h.calls.filter(method => method === "computer.inspect").length, 2);
  assert.equal(h.calls.includes("computer.act"), false);
  assert.equal(h.cursor.some(e => e.kind === "move"), false);
  takeover.setPaused(true);
  assert.equal(signals[1].aborted, false, "the completed turn must release its listener");
});

test("takeover discards pending decisions and the remainder of a batch", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const { createComputerTakeoverController } = await import("../electron/main/computer-use/takeover.ts");
  for (const scenario of ["inference", "paused", "batch"]) {
    const h = harness();
    const takeover = createComputerTakeoverController();
    const resume = () => { h.calls.push("resume"); takeover.setPaused(false); };
    const pause = () => {
      takeover.setPaused(true);
      if (scenario === "paused") setImmediate(resume);
      else resume();
    };
    const call = h.host.call;
    h.host.call = async (method, params) => {
      const result = await call(method, params);
      if (scenario === "batch" && method === "computer.act" && !h.calls.includes("resume")) pause();
      return result;
    };
    let decisions = 0;
    const handler = createComputerUseTool(deps(h, { takeover, complete: async () => {
      if (decisions++) return { text: '{"kind":"done","summary":"checked again"}' };
      if (scenario !== "batch") pause();
      return { text: JSON.stringify({ kind: "batch", actions: [
        { kind: "click", point: { x: 30, y: 20 } }, { kind: "click", point: { x: 60, y: 60 } },
      ] }) };
    } }));
    await handler(input({ instruction: "click both", maxSteps: 4 }));
    assert.ok(h.calls.includes("resume"), scenario);
    assert.equal(h.calls.filter(m => m === "computer.act").length, scenario === "batch" ? 1 : 0, scenario);
    assert.equal(h.calls[h.calls.indexOf("resume") + 1], "computer.inspect", scenario);
    assert.equal(decisions, 2, scenario);
  }
});

test("a disabled feature refuses before anything is read", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness({ settings: { computerUse: { enabled: false } } });
  const result = await createComputerUseTool(deps(h))(input());
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "COMPUTER_DISABLED");
  assert.ok(!h.calls.includes("computer.grantDescribe"), "no grant is read while disabled");
  assert.deepEqual(h.cursor, [], "nothing is drawn");
});

test("a session without a dedicated model follows the current chat model on each call", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness({ settings: { computerUse: { enabled: true } } });
  const seen = [];
  let modelId = "session-model";
  const tool = createComputerUseTool(deps(h, {
    resolveProvider: async (sessionId) => ({ id: sessionId, modelId, supportsVision: false }),
    complete: async (provider) => {
      seen.push([provider.id, provider.modelId]);
      return { text: '{"kind":"done","summary":"ok"}' };
    },
  }));
  assert.equal((await tool(input())).ok, true);
  modelId = "new-model";
  assert.equal((await tool(input())).ok, true);
  assert.deepEqual(seen, [["session-1", "session-model"], ["session-1", "new-model"]]);
});

test("an absent grant is minted for the session, carrying only the user's settings", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness({
    grant: null,
    settings: {
      computerUse: {
        enabled: true,
        model: { providerId: "p1", modelId: "ui" },
        defaultCapture: "a11y-and-pixels",
        actionBudget: 7,
      },
    },
  });
  const published = [];
  const result = await createComputerUseTool(deps(h, { onGrant: (next) => published.push(next) }))(input());
  assert.equal(result.ok, true);
  const minted = h.log.find((entry) => entry.method === "computer.grantCreate");
  assert.ok(minted, "the handler mints the grant itself (ADR 0344)");
  // No target: the scope is the host's decision, not this handler's.
  assert.equal(minted.params.targetId, undefined);
  assert.equal(minted.params.origin, "agent");
  assert.equal(minted.params.sessionId, "session-1");
  assert.equal(minted.params.capture, "a11y-and-pixels");
  assert.equal(minted.params.actionBudget, 7);
  assert.equal(published.at(0)?.grantId, "cug_auto", "the indicator is told at once");
  assert.equal(published.at(-1), null, "the indicator clears once the run completes");
  const revoked = h.log.find((entry) => entry.method === "computer.grantRevoke");
  assert.deepEqual(revoked?.params, { reason: "completed" });
});

test("defaults to screenshot capture, unlimited budget, and auto-revokes on completion", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness({ grant: null });
  const published = [];
  const result = await createComputerUseTool(deps(h, { onGrant: (next) => published.push(next) }))(input());
  assert.equal(result.ok, true);
  const minted = h.log.find((entry) => entry.method === "computer.grantCreate");
  assert.equal(minted?.params.capture, "a11y-and-pixels");
  assert.equal(minted?.params.actionBudget, undefined);
  const revoked = h.log.find((entry) => entry.method === "computer.grantRevoke");
  assert.deepEqual(revoked?.params, { reason: "completed" });
  assert.equal(published.at(-1), null);
});

test("a user Stop refuses the automatic mint instead of restarting the run", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness({
    grant: null,
    grantCreate: () => {
      throw Object.assign(new Error("the user stopped computer use"), {
        errorCode: "COMPUTER_STOPPED_BY_USER",
      });
    },
  });
  const result = await createComputerUseTool(deps(h))(input());
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "COMPUTER_STOPPED_BY_USER");
  assert.match(result.content.message, /Do not retry/i);
  assert.ok(!h.calls.includes("computer.inspect"), "nothing is read after a Stop");
  assert.deepEqual(h.cursor, [], "nothing is drawn");
});

test("a switch asks the host to bind the named window and nothing else", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  const answers = ['{"kind":"switch","window":"88:4"}', '{"kind":"done","summary":"read it"}'];
  let asked = 0;
  const result = await createComputerUseTool(
    deps(h, { complete: async () => ({ text: answers[Math.min(asked++, answers.length - 1)] }) }),
  )(input({ instruction: "read the other window" }));
  assert.equal(result.ok, true);
  const inspects = h.log.filter((entry) => entry.method === "computer.inspect");
  assert.equal(inspects.at(0)?.params.targetId, undefined, "the first look is the bound window");
  assert.equal(inspects.at(1)?.params.targetId, "88:4", "the switch goes through the host");
  assert.ok(!h.calls.includes("computer.act"), "a switch dispatches no input");
});

test("a grant owned by another session is refused", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  h.grant.sessionId = "session-2";
  const result = await createComputerUseTool(deps(h))(input());
  assert.equal(result.errorCode, "COMPUTER_GRANT_IN_USE");
});

test("an unavailable chat model stops before grant creation and never asks for a dedicated model", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness({ grant: null });
  const result = await createComputerUseTool(deps(h, { resolveProvider: async () => null }))(input());
  assert.equal(result.errorCode, "COMPUTER_NOT_CONFIGURED");
  assert.doesNotMatch(result.content.message, /Settings > Computer use/);
  assert.ok(!h.calls.includes("computer.grantCreate"));
  assert.ok(!h.calls.includes("computer.inspect"));
});

test("invalid arguments are refused by the shared validator", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  const tool = createComputerUseTool(deps(h));
  for (const args of [{}, { instruction: "" }, { instruction: "x", uid: "0.1#ab" }]) {
    const result = await tool(input(args));
    assert.equal(result.errorCode, "INVALID_ARGUMENT", JSON.stringify(args));
  }
});

test("a run that the model ends immediately dispatches nothing and closes the overlay", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  const result = await createComputerUseTool(deps(h))(input());
  assert.equal(result.ok, true);
  assert.equal(result.content.outcome, "done");
  assert.ok(!h.calls.includes("computer.act"), "nothing was dispatched");
  assert.equal(h.cursor.at(-1).kind, "hide", "the drawn cursor is taken down");
});

test("observeOnly never asks the model and never acts", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  let asked = 0;
  const result = await createComputerUseTool(
    deps(h, {
      complete: async () => {
        asked += 1;
        return { text: '{"kind":"action","action":{"kind":"click","uid":"0.1#ab"}}' };
      },
    }),
  )(input({ instruction: "what is on screen", observeOnly: true }));
  assert.equal(result.ok, true);
  assert.equal(asked, 0);
  assert.ok(!h.calls.includes("computer.act"));
});

test("a model answer naming an element the host never showed is refused locally", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  const result = await createComputerUseTool(
    deps(h, { complete: async () => ({ text: '{"kind":"action","action":{"kind":"click","uid":"9.9#ff"}}' }) }),
  )(input());
  assert.ok(!h.calls.includes("computer.act"), "the invented element never reaches the host");
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "COMPUTER_ACTION_REJECTED");
});

test("a host refusal keeps its own code in the tool result", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  const h = harness();
  const host = {
    call: async (method, params) => {
      if (method === "computer.act") {
        throw Object.assign(new Error("secure input is active"), {
          errorCode: "COMPUTER_SECURE_INPUT_REFUSED",
        });
      }
      return h.host.call(method, params);
    },
  };
  const result = await createComputerUseTool(
    deps(h, {
      getHost: () => host,
      complete: async () => ({ text: '{"kind":"action","action":{"kind":"click","uid":"0.1#ab"}}' }),
    }),
  )(input());
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, "COMPUTER_SECURE_INPUT_REFUSED");
});

test("starts in launch-ready desktop mode when no window is open and opens an app via open_app", async (t) => {
  const { createComputerUseTool } = await loadService(t);
  let openedWindow = false;
  const h = harness({
    grant: null,
    grantCreate: (params) => {
      if (!openedWindow) {
        throw Object.assign(new Error("no usable window"), { errorCode: "COMPUTER_SCOPE_VIOLATION" });
      }
      return grantFixture({
        grantId: "cug_opened",
        capture: params.capture,
        targetId: params?.targetId ?? "99:1",
        targetLabel: "WeChat",
        appKey: "wechat.exe",
      });
    },
  });
  const baseCall = h.host.call;
  const host = {
    call: async (method, params) => {
      if (method === "computer.listApps") {
        return {
          apps: [{ name: "微信", target: "C:\\Users\\tal\\Desktop\\微信.lnk", source: "desktop" }],
        };
      }
      if (method === "computer.openApp") {
        openedWindow = true;
        return { launched: true, alreadyRunning: false, appName: "微信", targetId: "99:1" };
      }
      return baseCall(method, params);
    },
  };
  const answers = [
    '{"kind":"open_app","app":"微信"}',
    '{"kind":"done","summary":"opened WeChat"}',
    '{"verdict":"complete"}',
  ];
  let idx = 0;
  const result = await createComputerUseTool(
    deps(h, {
      getHost: () => host,
      capture: async () => ({ mimeType: "image/png", base64: "opened-window" }),
      complete: async () => ({ text: answers[Math.min(idx++, answers.length - 1)] }),
    }),
  )(input({ instruction: "打开桌面的微信" }));
  assert.equal(result.ok, true);
  assert.equal(result.content.outcome, "done");
  assert.equal(idx, 3, "the newly bound window was reviewed");
  assert.ok(result.content.steps.some((step) => step.action === "open_app" && step.ok));
});
