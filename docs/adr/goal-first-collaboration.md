# ADR: Plan a goal before creating a group

- Status: Accepted
- Date: 2026-12-25

## Context

Choosing a template or a roster before describing a goal forces users to
predict which specialties they need. Creating a session to obtain a plan
would also leave a conversation behind for every dismissed preview. A second
execution engine would duplicate the existing permission and recovery rules.

## Decision

Star Command requests a bounded, tool-free proposal using the configured chat
account. Main sends a minimal project-eligible roster, not profile bodies or
project files. The renderer can display and change assignments but cannot set
task state, grant tools or approve a review. Main validates the proposal again
against the new group's actual project and roster on the first send.

Use the existing dependency board, tool policy, transcript and run ledger.
Reserve one task slot for a read-only reviewer who owns no production work.
That reply provides the final synthesis; an unsuccessful review never triggers
an extra success summary. Star Atlas groups similar roles for display only.

## Consequences

- Planning costs one model request even when a preview is discarded. A failed
  plan requires a retry or explicit manual setup, not a fallback dispatch.
- Goal workflows require at least two eligible experts and support up to eleven
  work items. Declared project files must be new or changed by the work batch.
- Existing calls omit the optional goal plan. Saved groups, individual profile
  IDs, custom tool grants and imports remain valid without a data migration.

See the [IPC specification](../spec/03-runtime/01-ipc-protocol.md) and
[goal delivery scenario](../spec/06-delivery/e2e/conversation.md#e2e-group-goal-delivery).
