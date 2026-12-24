# ADR: Embed planning in Computer, not a second desktop controller

- Status: Accepted
- Date: 2026-12-23
- Related: [ADR 0342](0342-os-computer-use-capability.md), [ADR 0344](0344-computer-use-whole-desktop-grant.md), [Computer use](../spec/03-runtime/computer-use.md)

## Context

The ordinary Computer loop waits for a model decision before an input and can
make another request just to propose completion before the independent visual
review. These round trips also affect simple navigation. A separate desktop
agent could plan and execute, but would have its own capture, permissions,
credentials, pointer and cancellation lifecycle.

## Decision

Adapt the local shortcut grammar, interaction boundaries and streaming first
candidate from [Open Skydive v0.6.4](https://github.com/Valen-Team/open-skydive/tree/803652aff4b231e18d2056546c87d454b7727094)
inside the existing TypeScript loop. Keep one controller: the StarAI host.
There is no MCP server, app bridge, new provider, input backend or persistent
state. The bundled Apache-2.0 notice identifies the modified upstream modules.

A deterministic shortcut can replace the first model decision. A continuation
may depend on a new native observation, but never on a previous grant or an
unchecked focus. Streaming may anticipate a pointer position, not an input.
On takeover, cancel only the current planning request and invalidate its
observation. Stop still ends the tool call. With matching screenshot evidence,
a fully dispatched action or batch can proceed directly to independent review.

## Consequences

A supported navigation command can reach host input with no planner round
trip while retaining the normal host checks. An ambiguous navigation label
or an unverified Find field can require user input. Other tasks still use the
session model and may not get faster. Supporting more shortcuts requires
anchored grammar and new failure cases, not general execution of model text.
No migration or permission change is required.
