# ADR 0207: Bounded same-path mutation recovery

- Status: Accepted
- Date: 2026-09-10
- Related: D186, D379, ADR 0087, E2E-140, E2E-141

## Context

The line-anchored mutation guard terminated a prompt after two counted failures
for the same path, although the first failure usually exposes a syntax, range,
or provenance correction and the second can be the agent applying it.

## Decision

The original limit was three counted failures. The 2026-12-26 amendment
keeps the third failure in the current turn and asks the agent to change
strategy. A malformed operation can otherwise exhaust every attempt while
the tool keeps returning the same suggestion. A shell patch may have applied
partially, so the agent must check the working tree before using a targeted
Edit. The runtime never blindly replays a command.

Six counted failures on one file or the shared shell patch key end the
executing agent's batch with `terminate: true` and the retriable
`MUTATION_RETRY_BUDGET_EXHAUSTED` code. Preserve the existing grace for each
recoverable code, successful-write resets and explicit approval boundaries.
A complete, unique exact replacement can be lowered to one anchored change
when a provider fills unused string fields with empty values. Validate any
nonempty tag and never infer a replacement from a rejected nonempty operation.

### Delegate ownership correction (2026-10-07)

The prompt scope is the executing agent, not the whole session, so recovery keys
include the parent or delegation owner instead of letting concurrent delegates
spend one another's attempts. Settlement releases a delegate's counters and
graces, a terminal tool error is carried into the delegate result, and the
failed chain stays resumable through the existing Task flow.

## Consequences

- More opportunities to repair an edit can cost extra model turns.
- The UI keeps the tool outcome accessible and discloses the diagnostic on
  request. The final pause has a Continue action. Its localized copy stays
  accurate when grace attempts change the number of calls.
- The IPC and tool result shapes remain compatible.

## Alternatives

- Keep the two-failure limit: rejected, an honest second correction can follow a
  distinct first error.
- Remove the limit: rejected, blind mutation loops must stay bounded.
