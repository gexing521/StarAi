# Canvas agent implementation plan

**Goal:** The right rail understands discussion and commands against a live, editable graph. A chat reply never doubles as a paid media prompt.

**Architecture:** Use the existing account-bound text runtime, with a native CanvasApply tool and no general-purpose tools. A typed, bounded edit batch uses only node identifiers. Validate the entire batch before applying it. Host-authorized media workers fill linked nodes; the canvas is the only destination. Retain episode mode separately.

**Stack:** TypeScript, TypeBox, pi-ai, Electron IPC, React, Zustand.

1. Exercise discussion, tool calls and invalid plans in `packages/agent-runtime/src/canvas-agent.test.ts`. Define the contract in `packages/shared/src/canvas.ts` and bind the configured provider in desktop Main.
2. Test `apps/desktop/test/canvas-agent.test.mjs` for graph edits, stale references, ownership and quote checks. Extend `electron/main/services/canvas-*` to validate sessions, keep project graph data separate from transient prompts, and reuse video/audio tools.
3. Replace the unconditional image send in `src/features/drama/image-board.ts`. Render and focus graph nodes in `ImageCanvas.tsx`, with review, receipts and cancellation in `CanvasCommands.tsx`.
4. Prove the user path in `test/fixtures/drama-studio.tsx`. Run offline Electron, relevant Node and Vitest suites, typecheck, lint, production build and diff checks. No real provider charges.
