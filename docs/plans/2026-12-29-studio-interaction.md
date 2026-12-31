# Creator-first studio implementation plan

**Goal:** Make a 12-shot episode usable at 1280 × 800 without sacrificing the owning conversation or losing editorial choices.

**Architecture:** Reflow the active drama tab and the existing composer only while the studio is visible. Send shot context through the normal composer submission path, keep review for paid renders, and reconcile their outputs in place. Store bounded project decisions and session view/job metadata separately in the local app profile; never write episode files from the renderer.

**Tech stack:** React, Zustand, TypeScript, Electron, Node test runner.

1. Extend `apps/desktop/test/fixtures/drama-studio.tsx` and `apps/desktop/test/drama-workbench.test.mjs`. Exercise a 12-shot episode, a real composer, cancel/confirm, progress and reorder/reopen. Run `node --test test/drama-*.test.mjs` from `apps/desktop` before and after implementation.
2. Connect `features/app/AppShell.tsx`, `components/Composer.tsx` and `features/chat/composer/hooks/useComposerSubmit.ts` to a scoped studio selection. Preserve ordinary work panel sizing, draft restore, commands, permissions and tab ownership. Verify a dismissible context, no replacement of a typed draft, and a usable narrow-window conversation.
3. In `features/drama`, add compact shot views, readable canvas focus, local progress, review and storage. Check project/worktree and episode isolation, inaccessible storage, stale paths and job IDs. Keep the native preview and payment boundaries.
4. Run the targeted Electron, composer, panel and localization suites, typecheck, build, lint and diff checks. Update the studio guide, acceptance notes and daily log, then commit and push the enterprise fork.
