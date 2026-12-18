# Unwritten file delivery implementation plan

**Goal:** A text-only virtual file link is not evidence of delivery.

**Architecture:** Use the existing bounded Agent recovery path for explicit file creation. Keep file lookup and permissions in the host. Provide actionable recovery on missing legacy virtual links without automatic submissions.

**Tech stack:** TypeScript, React, Vitest and isolated Electron.

1. In `packages/agent-runtime/src/progress-turn.test.ts`, reproduce a text-only synthetic output, test a real tool follow-up and repeated invalid output. Check stop and mode guards.
2. Update the runtime guidance and recovery and test a missing historical link in `apps/desktop/test/fixtures/markdown-chat-reference-runner.mjs`. Keep real file matches and older verified previews first.
3. Validate runtime, renderer, independent HTML and packaged app, then push the verified master commit.
