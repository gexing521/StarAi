# One-click conversation canvas implementation plan

**Goal:** Open the current chat's editable canvas and admit its first command without a library click.

**Architecture:** Main scopes an editor mount to the active conversation and project. Use the upstream automatic canvas entry and save lifecycle with an optional remembered board. Resolve startup prompts only against the first verified editor for that entry; preserve manual library navigation and revoke on switches.

**Tech Stack:** Electron, React, Node test, pinned Infinite Canvas CLI and official MCP.

---

1. In `apps/desktop/test/fixtures/infinite-canvas.mjs`, require a connected editor on the first sidebar click. Exercise immediate commands, reopening, manual selection, draft adoption and isolation. Run `node --test apps/desktop/test/drama-studio.test.mjs` against the old behavior.
2. Update `scripts/infinite-canvas/embed-cli.mjs`, `apps/desktop/electron/main/infinite-canvas-protocol.ts`, `apps/desktop/src/pages/InfiniteCanvasPage.tsx` and the managed MCP entry. Rebuild the CLI, verify persistence and guard stale calls in `apps/desktop/test/infinite-canvas-cli.test.mjs`.
3. Sync the guide and contracts, run the focused suites, build, lint and typecheck. Commit explicit files, push the fork and verify a fresh local ARM64 DMG. Use no paid providers or existing user libraries.
