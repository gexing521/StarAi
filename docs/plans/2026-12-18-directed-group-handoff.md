# Directed group handoff implementation plan

**Goal:** After a member asks to hand work to a named peer, a short approval should reach that peer once. Ordinary decisions must still stop the pipeline, and a denied cross-job write must not become a user troubleshooting request.

**Architecture:** Preserve the current host-owned messages, scheduler, employee grants and per-run budgets. Use the final decision and optional routing metadata rather than a new global cursor or a second model call. A tool policy handoff ends the current worker loop before any rejected payload can be replayed. The next member gets the conversation, not the failed arguments.

**Tech stack:** TypeScript, Node test runner, Vitest, isolated Host and Electron fixtures.

### 1. Reproduce the decisions

Add the reported questions and counterexamples to `packages/shared/src/group-chat.test.ts`. Exercise two successive user sends, changed recipients, tight budgets and ordinary questions in `apps/desktop/test/group-orchestrator.test.mjs`. Run `pnpm --filter @pi-desktop/shared test src/group-chat.test.ts` and `node --test apps/desktop/test/group-orchestrator.test.mjs` against the original implementation. The new cases should fail, the old ones should pass.

### 2. Make routing follow the confirmed task

Update the shared decision parser, `group-discussion.ts`, `group-router.ts` and handoff helpers under `apps/desktop/electron/main/services`. Preserve explicit user addressing, limits, stops and named coordination. Use a single work stage for a selected specialist. Unavailable or ambiguous targets cannot expand the audience. Keep the roster path for unspecified work.

### 3. Stop a misassigned tool turn locally

Cover a rejected source write and the independently authorized specialist in `apps/desktop/test/group-tools.test.mjs`. Check `packages/agent-runtime/src/group-employee.test.ts` for terminal policy replies and usage. Wire the decision through `group-tools.ts`, `group-employee-turn.ts` and `group-orchestrator.ts`; do not redirect Host denials, explicit targets, paid operations or coordinator plans. Update the employee instructions, localized copy and participation/runtime specs.

### 4. Keep the decision model separate from workers

Use the live high-concurrency Flash grant in `common/employee-routing.ts` and `services/group-decision.ts` only for Smart discussion or an unresolved handoff after a completed stage. Check grant absence, malformed choices, cancellation and usage in `employee-routing.test.mjs` and `group-orchestrator.test.mjs` with no live provider.

### 5. Validate and deliver

Build the affected packages, run the focused suites above plus `node --test apps/desktop/test/group-*.test.mjs apps/desktop/test/employee-scope.test.mjs`, typecheck the desktop and run the isolated smoke suite. Check the diff and commit only this change after the gates pass.
