# Audio argument compatibility Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Restore approved Seed Audio generation with schema-filled arguments without converting read-only calls to paid work.

**Architecture:** Normalize inert placeholders at the existing argument boundary. Keep model validation, host permissions, authenticated transport, idempotency and downloads intact.

**Tech Stack:** Electron, TypeScript, Node test runner.

---

### Task 1: Reproduce and repair

1. Add filled text, reference, sync and negative cases to `apps/desktop/test/star-ai-audio.test.mjs`. Run `node --test apps/desktop/test/star-ai-audio.test.mjs` and verify the old code rejects the approved requests.
2. In `apps/desktop/electron/main/services/audio-generation-service.ts`, distinguish placeholders from a real operation. Require explicit confirmation, an unambiguous model and a real prompt before clearing defaults from filled paid calls. Keep sparse calls strict.
3. Confirm the test sees one correct POST per approved case, none for conflicts, and only GETs for previews and recovery. Sync the runtime and E2E specs.

### Task 2: Verify and deliver

1. Run desktop audio tests, `pnpm --filter @pi-desktop/desktop typecheck` and the desktop build.
2. Use the approved three samples once each through the signed-in client if available. Validate actual output separately from local fixtures; resume uncertain results by ID only.
3. Review the task diff, record results and commit only scoped files on master per fork policy.
