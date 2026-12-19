# Chat HTML link activation implementation plan

**Goal:** A generated HTML link must open the correct verified file or give actionable feedback, without native navigation to an untrusted scheme.

**Architecture:** Keep file resolution with the existing host and the session-bound preview path. Test production Markdown rendering and native clicks with synthetic data before and after the change.

**Tech stack:** TypeScript, React, Electron and Node test.

1. Reproduce with `apps/desktop/test/fixtures/markdown-chat-reference.jsx` and `markdown-chat-reference-runner.mjs`. Check plain HTML names, authored destinations and missing or invalid links.
2. Correct the narrowest failing boundary in the chat link pipeline, preserving allowed roots, session isolation and source-line behavior. Update the relevant UX and E2E specs.
3. Run link tests, desktop typecheck, lint, build and isolated Electron clicks. Review, commit, validate the candidate and push on master.
