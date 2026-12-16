# Group participation implementation plan

**Goal:** In a three-person discussion, a collective greeting reaches every unmuted member once. A targeted question never falls back to an unrelated member.

**Architecture:** Keep selection in the main-process group planner and admission limits in the orchestrator. Use optional normalized group preferences in the existing JSON config. Keep the renderer observational; explicit invitations use the normal group send path. No new transport or storage service.

**Tech stack:** TypeScript, Electron, React, shared contracts, node:test and Vitest.

## Steps

1. In `apps/desktop/test/group-orchestrator.test.mjs`, reproduce the greeting, mentions, mute isolation, multi-message fairness, bounded dispatch, stop and supervisor behavior using the in-memory host. Add preference and mention cases to `packages/shared/src/group-chat.test.ts`. Verify red on the old planner.
2. Extend `packages/shared/src/group-chat.ts` and `apps/desktop/electron/main/services/group-router.ts`. Recognize explicit targets first, local discussion intents second, then validated supervisor choices or relevance and recency fallback. Keep other modes intact.
3. In `apps/desktop/electron/main/services/group-orchestrator.ts`, separate per-message budget from simultaneous workers, keep the project write lock, and report speaker progress. Pass completed earlier rounds to the next decision. Stop on completion, abort or either limit.
4. In `apps/desktop/src/features/chat/group/` and `packages/i18n/src/locales/employees-catalog.ts`, expose the policy and limits, visible progress, manual invitation and broadcast while preserving draft and mention behavior. Check interaction and localization.
5. Run `pnpm --filter @pi-desktop/shared build`, `pnpm --filter @pi-desktop/shared test`, `node --test apps/desktop/test/group-*.test.mjs`, the i18n build and desktop typecheck. Check scoped lint, spec and diff. Stage only this task's paths and deliver on the fork's master branch.
