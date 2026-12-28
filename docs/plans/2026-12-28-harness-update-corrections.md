# Harness and update corrections implementation plan

**Goal:** Correct the reproduced regressions without changing existing billing records, user checkouts or updater trust policy.

**Architecture:** Use per-request runtime state rather than persistent summary text for temporary context. Keep host-core authoritative for checkout lifecycle and cancellation. Keep installation rollback and cache promotion in the macOS updater.

**Stack:** TypeScript, Vitest, Rust/Tokio, Electron, Node test.

## 1. Context and delegation

- Reproduce repeated recovery instructions on a multi-request run, small warm-cache rewrites, CJK plan clipping, and previous-summary replay in `packages/agent-runtime/src/{tool-batch-lifecycle,microcompact,compaction-restoration}.test.ts`.
- Bound restoration using the output-cap estimator and omit it from durable summaries. Retain useful large pressure relief without rewriting hot prefixes for tiny results. Consume nudges once per logical request.
- Exercise model mismatch and resumed fork behavior in `delegation-runtime.test.ts`. Make failures explicit, preserve the configured role, and align cache options in `subagent-model-binding.ts`.
- Run `pnpm --filter @pi-desktop/agent-runtime test` and typecheck. Expect no stale plan, no silent context downgrade, and no regression on isolated sessions.

## 2. Host boundaries

- Update `crates/host-core/src/session_worktrees/delegate/tests.rs` to require a retained, uncommitted standalone checkout and unchanged project HEAD. Keep isolated merge tests. Test cancellation during setup and harmless Bash false positives.
- Enforce these boundaries in `session_worktrees/delegate.rs`, `rpc/mod.rs`, and `tools/bash_security.rs`. Keep normal shell consent in effect. Run `cargo +1.95.0 test -p host-core --locked --offline` for the affected modules.

## 3. Desktop services

- Test mixed CJK/English retrieval in `apps/desktop/test/employee-knowledge-service.test.mjs`; use balanced candidates in `employee-prompt-helper.ts`.
- Test macOS rollback and differential staging in `apps/desktop/test/mac-adhoc-updater.test.mjs`. Ensure staged downloads do not replace a valid installed baseline prematurely and keep the previous bundle until relaunch succeeds.
- Run focused Node tests, desktop typecheck, lint, format and diff checks. Sync runtime, worktree and update documentation and record verification before delivery.

## Verification record

- Base: `origin/master` at `5c9cbcce7`. Environment: macOS arm64, Node 26.8.1, Rust 1.95.0. Used isolated data, temporary test certificates and loopback providers.
- Runtime: 155 files / 2,340 tests passed. Adding 5,000 Han characters to the summary used to increase the checkpoint estimate by only 1,250 tokens. The regression now covers both the rendered provider request and the calibrated message estimate. Runtime build, bundle, desktop typecheck and lint passed.
- Host: 1,447 tests passed; one live marketplace test ignored. Clippy completed with three warnings outside the changed files. The architecture check still flags three unchanged computer modules. `cargo fmt --check` reports 18 files; comparison with the base found no new rustfmt differences in any of the eight edited Rust files.
- Desktop: 60 tests passed, including a real temporary signing process terminated by SIGKILL, fixture app replacement, rollback and LaunchServices relaunch. The elevated helper ran without elevation with a simulated launch failure. Developer ID staging used a simulated native updater. Neither test substitutes for an installed production smoke test.
- Offline E2E: smoke, subagents, subagent-models, subagent-parent-error, send-now-subagents, checkpoint-lifecycle, compaction-restore-tool-pairs, compaction-tail, context-usage-compaction and plan passed. The Send now fixture needed the current turn-start and mode hooks. Two live-model and three environment-dependent plan checks were skipped. No billing multiplier or live relay error was measured.
