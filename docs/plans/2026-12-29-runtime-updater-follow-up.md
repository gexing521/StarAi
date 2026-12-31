# Runtime and updater follow-up implementation plan

**Goal:** Address the four reported regressions against `4a40dfcdd` without changing permission modes, checkpoint persistence or update eligibility.

**Architecture:** Keep shell parsing and policy in the Rust Host. Classify input documents separately from their command lines, inspect executable input and substitutions, and exempt only known pattern positions. Reuse the runtime's automatic checkpoint threshold and the updater's existing error channel.

**Tech stack:** Rust, TypeScript, Vitest, Node test, temporary macOS files, loopback model.

1. Add failing cases to `crates/host-core/src/tools/bash_security_tests.rs`. In `bash_security.rs` and the sibling lexer/operand helpers, retain redirections, distinguish script input from prose, handle comments and case patterns, and preserve native operands alongside shell escapes. Run `cargo +1.95.0 test -p host-core --locked --offline -- bash_security permissions` using only inert command strings for classifier tests.
2. Add fixture coverage in `packages/agent-runtime/src/compaction-restoration.test.ts` and `tool-batch-lifecycle.test.ts`. Render validated Host tags within the existing header budget in `compaction-restoration.ts`; use the shared automatic trigger in `runtime.ts`. Verify the next request and persisted checkpoint with `pnpm --filter @pi-desktop/agent-runtime test`.
3. Exercise unreadable archives in `apps/desktop/test/mac-adhoc-updater.test.mjs`, guard stat and access in `apps/desktop/electron/main/mac-adhoc-updater.ts`, and rerun the updater tests. No actual installation or production model requests.
4. Sync domain specs, E2E scenarios and the daily log. Build, typecheck, lint, run local Host/sidecar checks, inspect the scoped diff and push validated work on master.
