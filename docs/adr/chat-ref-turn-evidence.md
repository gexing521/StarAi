# ADR: Chat references use turn evidence and explicit incomplete results

- Status: Accepted
- Date: 2026-12-18
- Amends: ADR 0262

## Context

A bounded composer listing is not a complete catalog. In a parent folder with
several projects, a shallow index can omit the only matching file or conceal a
second one. A command can edit a file without producing a review change even
when a prior tool identified it exactly.

## Decision

Keep lookup in the host. Reconstruct file hints from persisted tool events of
the owning answer, independent of its Markdown syntax. Treat observations as
location evidence only. An exact path wins within the root. Hints must match
the entire supplied suffix and a current contained regular file. Never search
another session or an external root for a hint. Ordinary absolute file actions
retain ADR 0339. No hints are sent over the remote protocol.

Reuse the workspace search listing rather than raising the composer cap.
A bounded or ambiguous result can feed a local chooser but cannot prove a
miss or authorize an automatic action. A selection requires fresh resolution.
The nullable lookup API stays available to non-interactive callers.

When a file moves, a strict miss should not be a dead end. Keep the original
lookup contract: after a miss, a direct local open may separately request
same-name alternatives within the source project folder. Even one candidate
requires a deliberate selection and a new exact lookup. Never infer identity
from a shared filename, search outside the project or rewrite history. A
user may draft a read-only search instead of recreating a costly output.

## Consequences

No history rewrite or database migration is needed. Existing tool events are
sufficient for many older turns. These references open current files, not
immutable copies; paths without retained content cannot recover deleted bytes.
Explicit extended search trades latency for broader coverage and remains bounded.
