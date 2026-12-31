# Canvas image workflow implementation plan

**Goal:** Start with a project picker and a working image canvas, not a chat or episode draft.

**Architecture:** Reuse session coordination and the infinite viewport. A canvas command creates a node before a typed, host-authorized image request. The main process returns a project-relative image path; the chat prompt pipeline is not involved. Retain the episode workflow as an explicit switch.

**Stack:** React, Zustand, Electron, host-core tool authorization, StarAI media transport.

1. Exercise project confirmation, title and mode isolation in `work-panel-tabs.test.mjs`; update `useOpenDrama.ts` and session creation.
2. Exercise authorization, storage and references in `canvas-image.test.mjs`; wire the shared channel and main handler.
3. Add the board and command rail to `DramaWorkbench.tsx` and `AppShell.tsx`. Verify pending, success, modification and failure in the offline `drama-studio.test.mjs` fixture.
4. Sync component and E2E specs, build shared and localization packages, typecheck desktop and run targeted tests.
