# Group handoff decisions and file delivery implementation plan

**Goal:** Pause a handoff at a final user decision even when followed by choices; avoid misreporting attached files as missing.

**Architecture:** Share one question detector across the scheduler, reply routing and display. Preserve the explicit user handle and keep peer handoffs and quoted examples out. Separate bounded text excerpts from metadata-only references without widening permissions or persisting file contents.

**Tech stack:** TypeScript, Electron main, Node test, Vitest, isolated host-core.

1. Reproduce the final Markdown choice list and mixed formats in `apps/desktop/test/group-orchestrator.test.mjs` and `packages/shared/src/group-chat.test.ts`. Verify failures with Node test and Vitest.
2. Update the decision logic in `packages/shared/src/group-chat.ts` and the existing group input/prompt boundary under `apps/desktop/electron/main/services/`. Verify pause, answer return, normal peer handoff, paste budgets, binary reference, and follow-up behavior.
3. Sync the group UX and conversation specs, rebuild shared, test the group and composer suites, run desktop typecheck/build, lint and `node scripts/e2e-group-chat.mjs`, then push the validated fix on master.
