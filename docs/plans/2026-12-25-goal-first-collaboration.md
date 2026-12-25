# Goal-first collaboration implementation plan

See the [decision record](../adr/goal-first-collaboration.md) for the rationale and compatibility constraints.

**Goal:** Start a reviewed, interruptible workflow from one goal without picking a team or losing existing teams.

**Architecture:** Reuse the desktop group scheduler and its board, work permissions, stop/resume ledger, and transcript. Add a bounded tool-free planning request and revalidate a proposed or edited work list before the first send. Organize the directory by specialty without migrating profiles.

**Tech Stack:** TypeScript, Electron IPC, React, i18next, node:test, Vitest.

---

### Task 1: Separate the two destinations

1. In `packages/i18n/test/user-facing-copy.test.mjs`, assert that the sidebar, settings, directory, dialog and empty states agree in all catalogs. Run `pnpm -C packages/i18n test` to reproduce the old labels.
2. Update `packages/i18n/src/locales/employees-catalog.ts` and `apps/desktop/src/components/SidebarNavigation.tsx`. Keep existing route keys, visibility, import formats and released history. Verify the new labels and scheduled-task fallback.

### Task 2: Make experts easier to find

1. Exercise specialty filters, duplicate roles, personal overrides and retained preselection in `apps/desktop/test/creative-crew-user-path.test.mjs`.
2. Share the category projection between `apps/desktop/src/pages/EmployeesPage.tsx` and `apps/desktop/src/components/employees/EmployeeEditorDrawer.tsx`. Keep each profile reachable. Select by assignment instead of copying fixed template rosters for goal-based work.

### Task 3: Plan and run

1. Test untrusted proposals, project activation, changed rosters and read-only terminal review in `apps/desktop/test/group-goal.test.mjs` and `apps/desktop/test/group-task-board.test.mjs`.
2. Extend `packages/shared/src/{group-chat,protocol}.ts` and route the request via `apps/desktop/electron/main/ipc/employees-ipc.ts`. In `apps/desktop/electron/main/services/group-goal.ts`, validate exact members, task dependencies and output claims. Hand only a fresh, locally built board to `group-orchestrator.ts`.
3. Add a goal view in `apps/desktop/src/features/chat/group/GroupCreateDialog.tsx`. Allow automatic launch or preview and edits, prevent stale or duplicate starts and retain manual drafts. Verify in the isolated Electron fixture `apps/desktop/test/fixtures/group-workspace.tsx`.

### Task 4: Verify and deliver

Update the IPC, UI and E2E specs. Build shared and locale packages. Run the group, directory and scheduling tests, desktop typecheck, build, lint and architecture check. Use only isolated profiles, synthetic data and simulated completions. Inspect the staged diff and land only the tested files on the fork's master.
