# Resume a dismissed desktop update — Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Let an Automatic user explicitly resume the available release without re-enabling unattended downloads of an ignored release.

**Architecture:** Keep delivery in Electron Main. Recheck the packaged feed before resuming, use the existing ordered dismissal writes and electron-updater's single transfer, and leave required updates and manual-only packages on their existing paths. Use the existing IPC actions and shared Settings controls.

**Tech Stack:** TypeScript, electron-updater, React, i18next, node:test, isolated Electron.

---

### Task 1: Reproduce and fix delivery

1. Add a `0.0.25` → `0.0.27` restored-dismissal test to `apps/desktop/test/updater-controller.test.mjs`: `await controller.check(); await controller.check({ manual: true });` must move from available to downloading. Run `node --test apps/desktop/test/updater-controller.test.mjs` and confirm the old code remains available.
2. In `apps/desktop/electron/main/updater.ts`, distinguish explicitly requested in-app delivery from background checks. Only a matching eligible result may lift the dismissal. Test cancellation, retry, progress, readiness, manual mode, and failures; rerun the controller tests.

### Task 2: Verify the user action

1. Exercise Download update in `scripts/e2e/settings-scroll.jsx`, verifying progress and Restart to update, plus the manual download-page action. Run `pnpm test:e2e:settings-scroll` to confirm the old row lacks the action.
2. Update `apps/desktop/src/features/settings/agent-sections.tsx`, `apps/desktop/src/components/UpdateBanner.tsx` and the `packages/i18n/src/locales` catalogs. Reuse the shared update state, including after a same-version restart of a transfer.
3. Sync the update interaction, process and E2E specs. Run the updater suites, localization tests, desktop typecheck and build, lint, architecture guard and isolated Settings E2E. No production feed, real installer, or user profile is needed.
4. Review and commit only task files on `master` per fork policy. Recheck the committed candidate before pushing to `origin/master`.
