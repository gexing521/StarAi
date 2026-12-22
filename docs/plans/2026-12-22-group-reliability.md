# Post-0.0.25 group chat and takeover fixes Implementation Plan

**Goal:** Fix the seven reproduced regressions and the unscoped collaboration control assertion without changing unrelated workflows.

**Architecture:** The Host owns durable session, task and document checks. Electron coordinates scheduling and approval snapshots, while the computer loop invalidates decisions across a human takeover. Prefer per-run ownership over replacing a session-wide entry and fresh evaluation over replaying queued input.

**Tech Stack:** TypeScript, Electron, React, Rust, SQLite, node:test and Vitest.

---

### 1. Skill approvals

- [x] Reproduce a same-id project/global collision, an intervening edit and a disabled document in `apps/desktop/test/group-learning.test.mjs`.
- [x] Query the actual levels, match scope and refuse stale approvals. Guard the original body when saving at the Host.
- [x] Run desktop and Rust skill tests. Verify the existing body and activation survive a conflict.

### 2. Computer takeover

- [x] Pause during inference and during a batch in `apps/desktop/test/computer-use-service.test.mjs`.
- [x] Track a takeover generation and re-observe instead of executing stale input in `packages/computer-use/src/loop.ts`.
- [x] Run the computer-use package and desktop service tests with simulated actions.

### 3. Group lifecycle

- [x] Exercise busy upgrade and waiting reload. Scope the radios in `group-participation-user-path.test.mjs`.
- [x] Serialize upgrades with session operations, check the durable turn and restore valid waiting snapshots from the group ledger.
- [x] Run the isolated Electron test and group orchestration tests. Verify a later answer clears the card.

### 4. Routines and delivery

- [x] Add overlap, cancellation, stale Host, failure and deletion cases to the desktop and Host tests.
- [x] Serialize group dispatch and settle only the responsible job. Pause dangling targets, retain history and allow explicit re-binding.
- [x] Validate Host, desktop and package regressions, typecheck, build, lint and both group and scheduled-dispatch E2E scripts. See the [verification record](../../memory/starai-desktop_2026-12-22.md) for results and pre-existing gate failures.
