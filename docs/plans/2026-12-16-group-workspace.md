# Group workspace and participation repairs Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Keep group controls visible, make creation and identity discoverable, and deliver a predictable, bounded, tool-free conversation to each employee.

**Architecture:** Keep session storage and the existing group configuration envelope. Use one measured composer stack and a responsive chat column. Reuse employee avatar validation and the existing group creation action. Keep file authorization in main; project validated content, never read paths parsed from prose. Separate participant selection from bounded execution and translate status codes at display time.

**Tech Stack:** TypeScript, React, Electron, shared schemas, i18next, Node test runner.

---

### 1. Workspace

- Reproduce blocked controls and inconsistent header backgrounds using the desktop layout fixture and the tests under `apps/desktop/test`.
- Move mentions from `src/components/ChatSurface.tsx` into `src/components/Composer.tsx`, confine absolute descendants, align chrome and test narrow and wide layouts in both themes.
- Verify that the last message, member actions and inspector controls remain reachable. Do not change home layout or single-chat typing.

### 2. Creation and identity

- Exercise the sidebar entry through member selection, defaults, validation, creation, and group settings. Test old configs and rejected images in `packages/shared/src/group-chat.test.ts`.
- Use the existing employee store and group JSON with an optional validated avatar. Provide a single group mark and default, not a member stack. Localize all controls.

### 3. Content and turn ownership

- Extend `apps/desktop/test/group-orchestrator.test.mjs` and shared projection tests with image follow-ups, unavailable files, final role, handoffs, mode coverage, concurrency, limits, cancellation and fallback.
- Use `electron/main/services/group-prompt.ts` and the existing attachment preparation boundary for bounded, permission-preserving context. Make tool limitations explicit; do not imply access to a reference that could not be expanded.
- Update `group-router.ts`, `group-discussion.ts` and `group-orchestrator.ts` to cover eligible speakers, keep user targeting authoritative and expose localized results.

### 4. Delivery

- Run shared and i18n builds/tests, desktop typecheck, isolated user-path and relevant regression tests, lint, build and diff checks. Recheck staged paths against the baseline and rerun the isolated paths on the tested commit.
- Update the component, design and E2E specs and the dated project log. Follow the fork's master workflow; exclude unrelated changes and do not release or attach to a user instance.
