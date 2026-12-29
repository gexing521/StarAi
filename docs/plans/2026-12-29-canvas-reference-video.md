# Canvas reference video fix implementation plan

**Goal:** Make a request for one clip of two characters reach review with both pictures, without canceling the request on a same-session refresh.

**Architecture:** Keep the native CanvasApply call as the only source of edits. Extend the internal single-reference contract with ordered video image IDs and paths; preserve single sources and v1 board files. Do not flatten two pictures into a new paid image or interpret arbitrary graph links as consent. Keep account checks, session ownership, the single-use quote and Host gate unchanged.

**Tech Stack:** TypeBox, TypeScript, React/Zustand, Electron, Node test and Vitest.

### 1. Reproduce the rejected pair and cancellation

- Add an offline two-character tool response to `packages/agent-runtime/src/canvas-agent.test.ts` and exercise the graph, queue and real media handlers in `apps/desktop/test/canvas-agent.test.mjs`.
- In `apps/desktop/test/fixtures/drama-studio.tsx`, simulate an in-flight plan, a same-owner refresh, approval, explicit stop and a late response. Run `node --test apps/desktop/test/{canvas-agent,drama-studio}.test.mjs` against the old code. Expect the pair to fail and the refresh to stop the planner.

### 2. Carry the reviewed images through one generation

- In `packages/shared/src/canvas.ts` and `packages/agent-runtime/src/canvas-agent.ts`, describe `sources: [leftId, rightId]` for a single video, never a file path. Reject conflicting or non-video lists. Keep discussion tool-free.
- In `apps/desktop/src/features/drama/{canvas-graph,canvas-queue}.ts`, link, resolve and review every source in order. Stop on missing inputs, including earlier outputs. In `apps/desktop/electron/main/services/canvas-media.ts` bind validated inputs to the quote, check current model limits and send the same list to authorization and transport. Test invalid inputs, expired terms, and one submission with two `image[]` entries.

### 3. Preserve ownership and verify

- In `apps/desktop/src/features/drama/`, distinguish a refresh from an owner change. Report deliberate cancellation without a spurious failure. Keep stale jobs blocked. Update the IPC, component and UI-shell specs and the user guide.
- Build shared, runtime and localization packages. Run `pnpm --dir packages/agent-runtime exec vitest run src/canvas-agent.test.ts`, desktop Node and isolated Electron tests, typecheck, lint, desktop build and `git diff --check`. Use no paid provider or installed profile. Validate and push only the task changes on the fork's `master`.
