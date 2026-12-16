# Runtime upgrade policy implementation plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Enforce new desktop release floors without interrupting accepted work, and distinguish the version of a request from the login version.

**Architecture:** Electron Main reuses the anonymous startup policy, deduplicates background checks and guards new task admission, not transport retries. The first-party relay validates request versions and exposes them only in admin log details.

**Tech Stack:** Electron, TypeScript, Node test runner, Go/Gin, React.

---

### 1. Runtime admission

- Add a failing clock/activation and rollback scenario to `apps/desktop/test/star-ai-upgrade-boot.test.mjs`. Run `node --test test/star-ai-upgrade-boot.test.mjs` in `apps/desktop`.
- Update `electron/main/star-ai-version-policy.ts`, `star-ai-upgrade-dialog.ts`, `entry.ts` and `ipc/register.ts` there. Keep running turns, approvals, cancellation and downloads available. Check on five-minute intervals, resume and foreground, and retain the last verified floor on network failure.
- Rerun boot and version-policy tests; expect one check per burst and unlock only on a validated rollback.

### 2. Per-request version

- Test `star-ai-session` transport, then pass `app.getVersion()` to first-party requests. Keep anonymous checks independent.
- In the relay repository, test `model/log.go` with valid, missing and invalid values. Preserve the version through Studio, strip it before provider relay, and show the optional field in `web/src/features/usage-logs/components/dialogs/details-dialog.tsx` for administrators only.
- Run Go tests, desktop and web type checks and relevant integration tests. Review both diffs and commit only scoped files on master. No release or minimum-version change.

### 3. Required Windows updates

- Exercise the packaged entry with a controlled NSIS engine and run controller tests for installed, ZIP and portable distributions.
- Use the packaged feed only. Before admission, hand a verified stable package to NSIS for silent restart. At runtime, preserve accepted work and install on normal exit.
- Check rollback, stale downloads, user preference restoration and in-app retry. Run the scheduled dispatch E2E and document Windows installed-build acceptance separately.
