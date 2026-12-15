# Verified assistant filename links implementation plan

**Goal:** Avoid advertising unresolved Markdown filename guesses as actionable links.

**Architecture:** Distinguish auto-detected basenames from explicit links. Use the owning session's existing bounded file resolution before rendering an action, then recheck on click. Do not change filesystem access or ambiguity rules.

**Tech stack:** React, remark, Electron, Node test runner.

1. Reproduce the false link with missing, duplicate and unique nested Go files in `apps/desktop/test/document-preview-electron.test.mjs` and `test/helpers/document-preview-renderer.jsx`.
2. Update `apps/desktop/src/lib/chat-links.ts` and `src/components/Markdown.tsx` to gate inferred filenames on a bounded, session-scoped lookup. Keep explicit destinations and formatting intact.
3. Run the Electron probe, chat link and resolver tests, desktop typecheck, lint and diff checks. Review the exact staged files before committing on master.

## Verification

- Candidate: the renderer and regression tests in this change on `master` at `2e13c7839`, whose tree equals `origin/main` at `ecd081abb`.
- The macOS arm64 Electron probe first failed on the ambiguous `order_service.go` link. After the fix it kept duplicate and missing guesses inert, retained the explicit destination, and opened the unique nested file at line 2. Streaming reuse, the 32-name limit, remote panes and late results after a pane switch passed.
- `document-preview-electron.test.mjs` and `markdown-chat-reference-user-path.test.mjs` passed in the 30-file desktop selection (274 passed, one Windows-only skip). `pnpm build:js`, desktop typecheck, `pnpm lint` and `git diff --check` passed.
