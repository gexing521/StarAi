# Board-owned Infinite Canvas conversations implementation plan

**Goal:** Keep the library independent of ordinary chats and let each open board own multiple Agent conversations.

**Architecture:** Attach an optional board ID to the Host session, using the existing transactional KV extension. Main verifies the active editor and the durable owner before binding. The renderer shows the existing chat surface only after that acknowledgement. A library-first entry preserves old boards without guessing which mixed-purpose chats should be moved.

**Tech Stack:** Rust Host, Electron, React, Node test, upstream CLI.

---

1. Reproduce `CANVAS_CHANGED` with strict null arguments in `apps/desktop/test/infinite-canvas-cli.test.mjs`. Normalize omitted top-level values in `apps/desktop/electron/main/infinite-canvas-mcp.ts`, retaining mismatched-target rejection. Run `node --test apps/desktop/test/infinite-canvas-cli.test.mjs` against the offline CLI and Host.
2. Test creation, invalid IDs, listing, search, forks and deletion in `crates/host-core/src/rpc/session_mode_create_tests.rs`. Add `canvasId` to session summaries, store the binding atomically and exclude those summaries from ordinary UI lists and slot reuse. Run `cargo test -p host-core --locked canvas_session` and rebuild Host.
3. Replace automatic bookmarks in `apps/desktop/electron/main/infinite-canvas-protocol.ts` with named-mount editor events and Host-verified binding. In `apps/desktop/src/pages/InfiniteCanvasPage.tsx`, separate library, connecting, connected and error states. Keep history, new conversation and editable examples inside the board. Update English and both Chinese catalogs.
4. In `apps/desktop/test/fixtures/infinite-canvas.mjs`, exercise gallery, first board, second conversation, cross-board denial, reload and exit in isolated Electron. Run `node --test apps/desktop/test/drama-studio.test.mjs`, build, typecheck, lint, review the diff and sync specs before committing to the fork. Do not invoke paid providers.
