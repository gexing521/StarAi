# ADR: Managed StarAI chat bindings follow the login and group

- Status: Accepted
- Date: 2026-12-22
- Related: [Outbound proxy](0177-user-configurable-outbound-proxy.md), [Provider transport recovery](0271-provider-transport-rebuild.md)

## Context

A running agent keeps its provider URL and local bearer across tool calls.
Draining a replaced HTTP listener protects the current stream, not the next
request after a tool. The system proxy can surface a closed local port as an
ambiguous socket reset. Neither a longer timeout nor a general retry can
safely distinguish this from a request already submitted upstream.

## Decision

Keep one active listener per verified login, account, provider and billing
group. Track chat grants independently of picker order, with a cancellation
signal per model. Remove grants on discovery, but extend them only after the
Host accepts the publication. Login replacement closes active, prepared and
draining listeners even when a non-catalog operation detects the change.

## Consequences

The bearer remains group-scoped and is checked against current grants on
small and long-running requests alike. Failed publication can temporarily
leave fewer live grants than the persisted directory, never more. No lease
timer, runtime retry, new Host protocol or database migration is needed.
Discovery outages still suspend the catalog; this does not keep a withdrawn
route alive or reconnect arbitrary network failures.
