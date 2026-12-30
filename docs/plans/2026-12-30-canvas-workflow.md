# Canvas-aware Agent implementation plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Route media creation through the visible Infinite Canvas editor and return locally processed deliverables as real nodes, without changing normal chat.

**Architecture:** Main selects a turn-local policy from the managed view, not prompt text. The runtime composes a fixed, reviewed workflow based on the pinned CLI instructions and the upstream editor's `agent-chat.ts`. Keep the official 13-tool transport; translate local file options in Main and use the existing guest media store. No model-selected network targets or guest access to host paths.

**Tech Stack:** TypeScript, Agent sidecar, Electron, pinned Infinite Canvas CLI, Node tests.

---

1. Assert provider-facing instructions, catalog and normal follow-up in `apps/desktop/test/infinite-canvas-cli.test.mjs`. Exercise scratch export, edited-file insertion and switching in `apps/desktop/test/fixtures/infinite-canvas.mjs`. Run these against the previous behavior first.
2. Add the scoped workflow in `packages/agent-runtime/src/canvas-workflow.ts`. Keep the custom persona, skills and unrelated tools. Remove competing built-in media routes only for canvas turns and fail closed when no editor is available.
3. In `apps/desktop/electron/main/infinite-canvas-mcp.ts` bind file options to the authorized workspace and scratch. Test denied roots, bounded reads, cancellation and round trips. Use `scripts/infinite-canvas/embed-cli.mjs` to reuse the upstream workbench's media registration and insertion. Rebuild the pinned resource.
4. Run `pnpm build:js`, desktop typecheck, `pnpm lint`, runtime and isolated Electron/Host tests. Review the guide, ADR and specs. No real providers. Stage explicit files only, verify the commit and push the fork.
