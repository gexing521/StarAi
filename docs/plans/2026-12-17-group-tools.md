# Group employee tool execution implementation plan

**Goal:** Default all sixteen starters and new employees to the highest employee tool preset (`auto`) across direct chats, group work and delegation. Enable real group execution under the actual session policy, never overwrite customizations or change session approval settings.

**Architecture:** Keep group routing and bounded history in main. Reuse the provider request path in agent-runtime for a bounded tool loop; only the existing Rust Host and registered local tool handlers can execute operations. No separate employee sessions or synthetic permission grants.

**Tech Stack:** Electron, TypeScript, pi-ai, Rust Host RPC, Node tests.

1. Reproduce that the group completion drops tool calls. Exercise a representative group send with an isolated Host and scripted provider. Verify actual reads, edits, commands and later employee verification, not just generated text.
   - Upgrade only canonical previous starter defaults. Keep installation and permission receipts separate to preserve deletion and later downgrades. Verify model pins, disabled profiles, custom tools, import restrictions and editor choices.
2. Factor the single provider request out of `packages/agent-runtime/src/one-shot-complete.ts`. Keep one-shot clients tool-free. Add a group runtime that validates the auto tool catalog, accounts for model input and tool replies, limits requests and prevents replay of side effects. Wire through `group-orchestrator.ts` and `ipc/register.ts` and update tool-aware group prompts. Use the group session ID for execution and per-employee affinity for the provider.
3. Verify denial, cancellation, limits, mutation ordering and duplicate media prevention with fake providers; run isolated group and employee user paths, typechecks and desktop build. Document behavior and commit only task files. No live provider, installer or release.
