# Phase 1 runtime recovery implementation plan

**Goal:** Preserve working context, execution order, and the selected workspace through the failure cases observed on `c053a0b7a`.

**Architecture:** Keep the Host as file and worktree authority. Store optional isolation in existing Task policy metadata, keep the full transcript intact, and use the existing ordered tool preparation and batch tickets for execution. Do not change workspace storage or the public RPC schema.

**Stack:** TypeScript, pi-agent-core, Vitest, Node test, Rust host-core, temporary Git repositories.

## 1. Delegation

- Reproduce standalone conflict and resume in a temporary Git repository. Add live and restored Task tests in `packages/agent-runtime/src/delegation-runtime.test.ts`.
- Resolve isolation from the chain, refuse explicit isolation without a local project, and keep forked context on the parent provider. Preserve ordinary delegation and model fallback. Update `delegation-policy.ts`, `delegation-history.ts` and `runtime.ts` in the same package.
- Run `pnpm --filter @pi-desktop/agent-runtime test delegation-runtime fork-subagent subagent-fallback` and repeat the real Host probe. A resumed read must see conflict markers, not the parent checkout.

## 2. Context and tool lifecycle

- Test eight fresh tool results on the next request, stale usage after pruning, plan expiry on completion and interruption, reused tool IDs, and invalid mixed batches.
- Update `packages/agent-runtime/src/microcompact.ts`, `runtime.ts` and streaming preparation. Protect unseen results, invalidate stale usage estimates, and confine the plan to its owning execution. Start Host file work only after the final call identity, tool checks and admission are known.
- Run the runtime test suite and build. Verify eight results on the wire, exactly two executions for two reads and none for rejected batches.

## 3. Group and permission ordering

- Add cancellation coverage in `apps/desktop/test/group-tools.test.mjs` and check the `accept-edits` policy in `crates/host-core/src/tools/bash_security_tests.rs`.
- Release `GroupToolQueue` writers on tail settlement and keep Bash confirmation consistent with the declared permission mode. Preserve concurrent readers and existing grants.
- Run `node --test apps/desktop/test/group-tools.test.mjs` and `cargo +1.95.0 test -p host-core --locked --offline -- session_worktrees bash_security permissions`.

## 4. Integration and delivery

- Sync runtime, permissions and E2E specs. Run desktop typecheck, lint, applicable E2E, architecture and diff checks. Keep unrelated work out of the commit and push the verified changes to `origin/master`.
