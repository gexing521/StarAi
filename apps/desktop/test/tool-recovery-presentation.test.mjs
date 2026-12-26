import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { slotSsr } from "./helpers/slot-ssr.mjs";

test("collapsed tools keep one quiet issue indicator and hide raw mutation diagnostics", async t => {
  const ssr = await slotSsr(t);
  const original = globalThis.window;
  globalThis.window = { piDesktop: { platform: "darwin", on: () => () => {} }, matchMedia: () => ({ matches: false }) };
  t.after(() => { globalThis.window = original; });
  const { ToolRow } = await ssr.load("/src/features/chat/transcript/ToolRow.tsx");
  const { AssistantErrorMessage } = await ssr.load("/src/features/chat/transcript/shared.tsx");
  const { TranscriptDisclosureProvider } = await ssr.load("/src/features/chat/transcript/disclosure.tsx");
  const row = message => ssr.render(createElement(TranscriptDisclosureProvider, null, createElement(ToolRow, {
    message: { id: "tool", role: "tool", createdAt: 1, ...message },
  })));
  for (const input of [
    { toolName: "Bash", toolStatus: "success", toolArgs: { command: "grep missing file" },
      toolResult: { details: { exitCode: 1, stderr: "shell diagnostic" } } },
    { toolName: "Edit", toolStatus: "error", toolArgs: { path: "src/app.ts" },
      toolResult: { details: { error: "edit diagnostic", code: "EDIT_PARSE_FAILED" } } },
  ]) {
    const html = row(input);
    assert.equal(html.match(/tool-row-issue/g)?.length, 1);
    assert.match(html, /aria-expanded="false"/);
    assert.match(html, /Failed/);
    assert.doesNotMatch(html, /tool-chip is-error|tool-row-status error|tool-row-state is-error|diagnostic/);
  }
  const denied = row({ toolName: "Bash", toolStatus: "denied", toolArgs: { command: "git status" } });
  assert.match(denied, /Denied/);
  assert.doesNotMatch(denied, /tool-row-issue/);
  const error = code => ssr.render(createElement(AssistantErrorMessage, {
    message: { id: "err", role: "assistant", status: "error", error: { code, message: "diagnostic" } },
  }));
  const paused = error("MUTATION_RETRY_BUDGET_EXHAUSTED");
  assert.match(paused, /aria-expanded="false"/);
  assert.doesNotMatch(paused.split("message-error-details")[0], /MUTATION_RETRY_BUDGET_EXHAUSTED/);
  assert.match(paused, /Continue/);
  assert.match(error("NETWORK_ERROR"), /aria-expanded="true"/);
  const { TurnProcess } = await ssr.load("/src/features/chat/transcript/TurnProcess.tsx");
  const header = code => ssr.render(createElement(TranscriptDisclosureProvider, null, createElement(TurnProcess, {
    turnId: "turn", processParts: [], visibleSteps: 1, isActive: false, failed: true,
    turnParts: [{ kind: "message", message: { id: "err", role: "assistant", status: "error", error: { code } } }],
  })));
  assert.match(header("MUTATION_RETRY_BUDGET_EXHAUSTED"), /Editing paused/);
  assert.match(header("NETWORK_ERROR"), />Failed</);
});
