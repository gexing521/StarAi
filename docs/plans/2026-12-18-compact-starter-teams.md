# Compact starter teams implementation plan

**Goal:** Reduce the actual default group rosters and show each member clearly before creation.

**Architecture:** Keep stable template IDs, group storage, staff directory and permissions. Use the shared rosters for both cards and one-click creation. Present two creative quartets and three trios, each with one full-stack developer. Schedule development last in handoffs.

**Tech stack:** TypeScript, React, CSS, Node tests and isolated Electron.

1. Cover exact rosters and creation in `apps/desktop/test/creative-crew*.test.mjs`; keep existing large-group coverage independent of the defaults.
2. Update `packages/shared/src/{creative-employee-presets,employee-presets}.ts`, `apps/desktop/src/pages/EmployeesPage.tsx` and `apps/desktop/src/styles/employees.css`. Sync UX and E2E specs.
3. Build shared, test membership and handoff, check desktop types, build and lint. Run the isolated creation journey on the candidate and push on master.
