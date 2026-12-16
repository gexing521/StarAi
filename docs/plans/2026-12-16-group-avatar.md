# Group avatar generation Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Generate a group icon with one click in creation and group settings.

**Architecture:** Reuse the existing avatar IPC, authentication, single-image generator, and local avatar storage. Pass a group title, not a conversation or member list. Keep the creation draft separate from saved settings.

**Tech Stack:** Electron, React, i18next, TypeScript, Node test.

---

### Task 1: Group prompt
1. Test `buildEmployeeAvatarPrompt({groupTitle: ...})` in `apps/desktop/test/employee-avatar-service.test.mjs` for named and unnamed icons.
2. Run `node --test apps/desktop/test/employee-avatar-service.test.mjs` and confirm red.
3. Extend `apps/desktop/electron/main/services/employee-avatar-service.ts`, `apps/desktop/electron/main/ipc/employees-ipc.ts` and `apps/desktop/src/lib/employees-api.ts` with a title-only group path. Rerun tests.

### Task 2: Shared picker and regression
1. Extend `apps/desktop/test/fixtures/group-workspace.tsx` for pending, failure, creation, saved changes and reset. Run `node --test apps/desktop/test/group-workspace.test.mjs` before implementation.
2. Add generation to `apps/desktop/src/features/chat/group/GroupAvatarPicker.tsx`, wire `GroupCreateDialog.tsx` and `GroupInspectorDrawer.tsx`, translate in `packages/i18n/src/locales/employees-catalog.ts`.
3. Build i18n, run the avatar and group tests, desktop typecheck and build. Commit only relevant files and push master. No paid generation.
