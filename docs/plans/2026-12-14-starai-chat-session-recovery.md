# Managed StarAI chat session recovery implementation plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Resume managed chat once after a confirmed pre-dispatch access token expiry, without repeating model work or misleading users about API keys.

**Architecture:** Keep refresh, session ownership and replay in the Electron main process. Parse only bounded JSON from the existing relay. Reuse the single pending refresh and the same serialized request. Do not change general runtime retries, media, billing, or custom providers.

**Tech Stack:** TypeScript, Electron, Node test runner.

---

1. Reproduce the failure with a fake relay in `apps/desktop/test/star-ai-session.test.mjs`. Test concurrent requests, a delayed stale response, failed refresh, account/session changes, cancellation, and non-expiry errors. Cover managed vs. custom 401 presentation in `apps/desktop/test/chat-error-presentation.test.mjs`.
2. Update `apps/desktop/electron/main/star-ai-session.ts` and the bounded parser in `star-ai-transport.ts`. Only HTTP 401 with `success: false` and `code: AUTH_TOKEN_EXPIRED` can trigger one replay. Require the same account, login session and revision. Update both chat surfaces and provider specifications.
3. Run the desktop StarAI and chat error tests, desktop type checks and `git diff --check`. Commit only the scoped changes on master and verify the pushed SHA. Do not publish a release or make paid calls.
