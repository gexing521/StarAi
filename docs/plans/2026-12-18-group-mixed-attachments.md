# Group mixed attachment repair implementation plan

**Goal:** Deliver a pasted brief, project lyrics and an audio reference in the same handoff, without misreporting a missing file.

**Architecture:** Keep project reads workspace-only. Admit only bounded composer text from the owning session's paste directory. Present media as references, not decoded content. Keep routing, permissions and persistence unchanged.

**Tech stack:** Electron main, TypeScript, Node test, Rust host.

1. In `apps/desktop/test/group-orchestrator.test.mjs` exercise real composer paste and live references. Run `node --test --test-name-pattern='mixed attachments|named MV' test/group-orchestrator.test.mjs` from `apps/desktop` and confirm the old prompt loses the brief and mislabels audio.
2. In `apps/desktop/electron/main/services/group-input.ts` and `group-prompt.ts` separate paste, project excerpt and audio reference handling. Check limits, denied paths and replay. Sync the conversation spec and isolated host scenario.
3. Re-run the targeted test, group and attachment suites, typecheck, build and `node scripts/e2e-group-chat.mjs`. Record results and push the validated fix on master.
