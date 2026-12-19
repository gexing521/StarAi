# ADR: StarAI Group Chat v2 Resilience, Durable Run Ledger, and Structured Protocol

- Status: Accepted
- Date: 2026-12-19

## Context

An architectural review of StarAI Group Chat identified recurring disconnection, stall, and recovery failures:

1. Group orchestration bypassed `agent-runtime`'s mature retry, `STREAM_FAILED` normalization, `ProviderTransportHealth`, and `onRetry` progress reporting.
2. `GroupToolRun.forEmployee` marked `dispatched = true` unconditionally (including read-only `Read`/`Glob`/`Grep` calls), permanently disabling outer retry and supervisor recovery after a single file read.
3. `completeGroupEmployee` shared a single `recovered` flag across stream drops, `stopReason === "length"`, and context-overflow checks, dropped partial text on failure (`"⚠️"`), and mutated `systemPrompt` / `messages[0]` across rounds (breaking prompt prefix caching).
4. Background StarAI directory sync failures called `suspend()` -> `transport.close()`, aborting live in-flight SSE streams across all sessions, while `star-ai-transport.ts` silently discarded `pipeline()` errors.
5. Group supervision depended on a single hardcoded high-concurrency Flash route and brittle `JSON.parse` extraction.
6. Run state, task boards, waiting-user owners, resumable cursors, and tool replay guards lived solely in Electron main memory, leaving no crash recovery or fencing against slow superseded writes.

## Decision

1. **Graceful Transport Draining (`star-ai-transport.ts`, `star-ai-account.ts`)**:
   - `suspend()` and model-list rotations invoke `retire()` instead of `close()`, rejecting new requests immediately while letting already-accepted streams drain cleanly; hard `close()` remains strictly for logout, account switch, and shutdown.
   - Stream `pipeline()` failures capture `upstreamStream` errors explicitly (before `response` `close` fires) and emit sanitized `requestId` / `status` / `code` diagnostics to the logger.
2. **Unified, Observable Retry & Recovery (`one-shot-complete.ts`, `group-employee.ts`, `group-tools.ts`, `group-employee-turn.ts`)**:
   - `requestCompletion` now reports `onRetry`, respects `maxTransientRetries` / `maxRateLimitRetries`, normalizes statusless mid-stream errors to `STREAM_FAILED`, extracts `requestId`, and feeds `createProviderTransportHealth` / `rebuildNodeNetworkTransport`.
   - `GroupToolRun` only marks `mutatingDispatched` on non-read-only tools and exposes serializable `GroupToolStateSnapshot`.
   - `completeGroupEmployee` separates truncation recovery (1/turn) from stream recovery (2/step, 6/turn) and post-tool empty-completion recovery (1/step), compacts older exchanges before checking context overflow, and appends dynamic recovery notes / receipt checkpoints at the tail instead of mutating `systemPrompt`.
   - Failed turns preserve streamed partial text and attach bounded `failureDetail` metadata (`code`, `providerStatus`, `requestId`, `phase`, `attempts`) rather than overwriting with `"⚠️"`.
3. **Fallback Supervisor Routing & Unified JSON Extraction (`employee-routing.ts`, `group-decision.ts`, `group-router.ts`, `group-supervision.ts`)**:
   - `groupDecisionRoutes` orders primary high-concurrency Flash -> alternate authorized Flash -> explicit leader pin.
   - Supervisor decisions share `extractFirstJsonObject` (balanced-brace scanning tolerating prose/fences).
4. **Durable SQLite v36 Run Ledger & Fencing (`group_runs_migration.rs`, `group_runs_rpc.rs`, `group-ledger.ts`, `employees-store.ts`)**:
   - Added `group_runs` table keyed by `session_id` with `run_id` and monotonic `seq` fencing, persisted `state_json`, `resume_json`, `waiting_json`, and `tool_state_json`.
   - `Database::open` recovers leftover `running` rows into `paused` with `notice = "interrupted"` and `resumable = true` when a cursor exists.
   - `GroupOrchestrator` checks `isCurrent()` before persisting replies and `employees-store.ts` drops stale out-of-order `seq` snapshots.
5. **Explicit Structured Protocol Tools & Capabilities (`group-employee.ts`, `group-protocol.ts`, `employee-profile.ts`, `employee-scope.ts`)**:
   - Added locally intercepted TypeBox protocol tools (`GroupHandoff`, `GroupAskUser`, `GroupTaskPlan`), prioritized over legacy text/regex parsing while preserving backward compatibility.
   - Added optional `groupDisciplines` on `EmployeeProfile` so custom job titles can explicitly opt into group tool disciplines without weakening the read-only default for unspecified custom roles.
6. **Prefix-Cache Stability (`group-context.ts`)**:
   - Dynamic query-specific recalled references append at the tail message instead of prepending to `messages[0]`.

## Consequences

- Existing SQLite databases upgrade cleanly from v35 to v36 with a pre-migration backup.
- Older sessions, mock hosts without `groupRuns.*`, and models that do not invoke protocol tools continue working without breaking changes.
- Full migration of group employee turns out of Electron main into the isolated `agent-runtime` sidecar worker remains a follow-up architectural step once protocol tools stabilize in production.
