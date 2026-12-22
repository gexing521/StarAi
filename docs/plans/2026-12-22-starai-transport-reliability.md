# StarAI managed chat transport reliability implementation plan

**Goal:** Keep an authorized tool-using turn connected when a live directory refresh reorders, adds or removes other models. Do not replay work or broaden the retry policy.

**Architecture:** Electron Main owns the loopback binding for a login, account, provider and group. HTTP completion is not turn completion. Narrow grants from an authenticated directory immediately; publish additions only after the Host transaction succeeds. Keep the Host RPC, database, runtime retry policy and relay unchanged.

**Stack:** Electron Main / TypeScript, Node HTTP, system SOCKS relay, `node:test`, Vitest and Host provider tests.

### 1. Establish invariants

- [x] Trace `star-ai-account.ts`, `star-ai-transport.ts`, `star-ai-session.ts` and the Host `providers/star_ai.rs` transaction. Check existing retirement, suspension and expiry behavior.
- [x] Reproduced `UND_ERR_SOCKET` through the actual catalog, simulated stream, tool result, original binding and system proxy in `apps/desktop/test/star-ai-transport-refresh.test.mjs` before editing production code.
- [x] Exercised order changes, grant changes, blocked/failed publication, concurrent refresh, login changes, shutdown and diagnostic privacy with controlled synchronization.

### 2. Repair binding ownership

- [x] Reuse the endpoint and local bearer within the same live scope. Fence grants per model and revoke removed scopes. Preserve graceful drain on temporary directory outage, but never permit a new request on a retired scope.
- [x] Keep previously valid grants on a failed publication only where confirmed by the fresh snapshot. Discard uncommitted bindings and additions. Reject stale publication after logout or shutdown.
- [x] Record only bounded lifecycle and failure metadata; distinguish expected cancellation from upstream failure. No socket retry, tool replay, timeout increase or paid calls.

### 3. Verify and deliver

- [x] Run desktop StarAI and network suites, runtime transport and recovery tests, Host StarAI tests, typecheck, build, lint, architecture and diff checks. See the record for the three existing architecture violations.
- [x] Update the provider spec, provider E2E scenarios, [decision](../adr/starai-chat-binding-lifetime.md) and the repository verification record in `memory/starai-desktop_2026-12-22.md`.
