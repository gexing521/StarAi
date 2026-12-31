# ADR: Retire digital employees and preserve conversation history

## Status

Accepted

## Context

The desktop no longer exposes the employee directory or team creation.
Startup continued to maintain profiles in the global subagent directory.
Those profiles could fill the entire delegation catalog and displace the
coding roles. Existing users may still have saved conversations and schedules.

## Decision

Remove installation, employee routing, group orchestration, memory writes,
editor actions and execution endpoints. Keep existing stored documents and
message snapshots. Recognize legacy employee metadata before merging custom
roles with built-ins. Reserve enabled built-in handles within the existing cap,
including explicit same-name user overrides.

Keep delegation and batching under the existing permission and concurrency
checks. Keep model and reasoning preferences independent of scheduling.
All enabled skills remain discoverable by ID, with descriptions selected
from the current request for large catalogs.

## Consequences

History remains readable without an active directory. Schedules bound to a
retired target pause until the user chooses an eligible conversation and
resumes them. An ordinary custom role with only a display name or a role
continues to work. A document with employee-specific avatar, preset,
knowledge or memory metadata is treated as archived. Users with many custom
roles may see fewer custom entries while the enabled built-ins are reserved.
