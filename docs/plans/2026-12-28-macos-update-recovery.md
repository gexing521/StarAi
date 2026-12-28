# macOS Update Recovery Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Keep required upgrades recoverable, visible and single-owner without admitting obsolete binaries or changing Windows delivery.

**Architecture:** Electron Main owns policy, a sandboxed progress window and the official download URL. The existing helper owns bundle replacement after exit; on failure it notifies the next launch, which rechecks the floor and waits for an explicit retry. Ordinary relaunch requests and the update installer never both own restart.

**Tech Stack:** Electron, electron-updater, TypeScript, React, i18next, node:test, macOS LaunchServices.

---

### Task 1: Required update gate

1. Reproduce the two broken boot fixtures with `node --test apps/desktop/test/star-ai-{upgrade,windows}-boot.test.mjs`. Isolate manual delivery and supply the Windows updater mock's base type. Add `apps/desktop/test/star-ai-mac-boot.test.mjs` covering progress, unavailable ZIP, download-page recovery, cancellation, retry and admission.
2. Update `apps/desktop/electron/main/{star-ai-upgrade-dialog,windows-update-boot}.ts` and add `mac-update-progress.ts`. Keep the Windows NSIS failure choices unchanged. Check listener and window cleanup on every completion.

### Task 2: Recovery and restart ownership

1. Extend `apps/desktop/test/{mac-adhoc-updater,star-ai-updater,shutdown-permission-relaunch}.test.mjs` with failed and successful handoffs, non-writable targets and competing restarts. Verify failures against the baseline before implementing.
2. In `apps/desktop/electron/main/{mac-adhoc-updater,updater,bootstrap/shutdown,index}.ts` preserve the current app on failed swaps, report failed attempts, and defer passive replacement when a separate relaunch is pending. Retain storage arguments and never prompt for administrator credentials during normal quit.
3. Expose an optional approval hint in `packages/shared/src/types/platform.ts`, `apps/desktop/src/{components/UpdateBanner,features/settings/agent-sections}.tsx` and `packages/i18n/src/locales/*/index.ts`. Verify both notice surfaces and all catalogs.

### Task 3: Release checks

1. Correct the signing transition guidance in both READMEs, the release policy and the release E2E scenarios. Do not change the minimum version, signing configuration or published feeds.
2. Run targeted update, shutdown, locale, build and isolated Electron checks, then review and commit only these changes on the fork's `master`. Check architecture growth before pushing to `origin/master`.
