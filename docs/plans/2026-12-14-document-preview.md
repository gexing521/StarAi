# Offline document preview implementation plan

**Goal:** A local chat document opens inside the work panel even when there is no project, without changing user-selected destinations.

**Architecture:** Keep `fs/resolveRef` and existing root resolution. Give the desktop Files tab a bounded document-only read, separate from plugin, MCP, remote and ordinary text/image reads. Parse Office containers in a disposable worker; paint typed content using React. Use PDF.js canvas pages without a document viewer or script layer. Keep editable project text in File Manager and Markdown in the existing renderer outside it.

**Tech stack:** Electron, React, TypeScript, Vite workers, zip.js, saxes and PDF.js.

## 1. Reproduce

- Extend `apps/desktop/test/chat-file-open-with-menu.test.mjs` with external Windows DOCX clicks with no workspace and primary-project Office/PDF clicks. Assert `calls.files[0][0]` is the resolved path, not a manager location. Keep explicit choices, positioned links and directories.
- Record `readUserOpenableFile` returning `binary` on a DOCX fixture. Add a desktop-only read test covering the replacement path, blob MIME, relative escapes and file caps. Run `node --test test/chat-file-open-with-menu.test.mjs test/document-preview.test.mjs` in `apps/desktop`; observe failures before implementation.

## 2. Implement

- Route after resolution in `apps/desktop/src/hooks/use-preview-target.ts`. Carry a local-only, bounded result via `packages/shared/src/protocol.ts`, `apps/desktop/electron/main/ipc/workspace-ipc.ts` and `apps/desktop/src/lib/api.ts`. Reject unsupported or remote requests; do not extend plugin results.
- Add `apps/desktop/src/lib/documents/` worker and models. Cap inflated bytes, entries, XML depth/nodes, cell expansion and images. Ignore external resources, scripts, macros and document styling outside an allowlist. Reject encrypted and broken input. Test order, visible text, formatting, images, unsafe relationships, CSV quoting and limits.
- Integrate in `apps/desktop/src/components/workpanel/FilesTab.tsx`, with page navigation, stale-read guards, worker cleanup and an explicit system-open action. Translate new messages across all catalogs.

## 3. Verify and deliver

- Exercise real clicks and visible document content in an isolated Electron fixture with the production worker build. Confirm a quick switch cannot reveal stale content, and failures retain the system-open action. No user profile, online viewers or model calls.
- Run targeted Node tests, shared and locale tests, `pnpm build:js`, desktop typecheck/build, `pnpm lint`, and `git diff --check`. Update IPC, UX, E2E and engineering notes. Stage only validated paths, push master and compare remote SHA.

## Verification record

- Reproduced the previous binary result and the misrouted chat clicks. Added negative tests for expanded tables and images, malformed ZIP sizes and offline Markdown plugin isolation.
- Task base: `ad2652643` on `master`, same tree as `origin/main` at `6f208312e`. The isolated macOS arm64 Electron test exercised the production CSP, preload, workspace handlers and real Vite workers. It verified a non-empty local PDF CMap response and painted pages without using an online viewer.
- Final desktop selection: 20 test files, 182 passed, one Windows-only skip. Shared and i18n tests, three package type checks, production JS build and lint passed. Windows path simulation is not native Windows acceptance; no installers were built for this task.
