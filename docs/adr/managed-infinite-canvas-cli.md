# ADR: Managed Infinite Canvas CLI and turn-scoped MCP

- Status: Accepted
- Date: 2026-12-30
- Supersedes [Embedded Infinite Canvas](embedded-infinite-canvas.md) for deployment, data ownership and Agent interaction.

## Context

The browser build owns an IndexedDB library and does not publish the upstream server's editor bridge. A separately installed MCP server would operate on another workspace. A private DOM automation or operation protocol would duplicate upstream validation, undo and asset handling.

## Decision

Bundle the pinned upstream CLI, workbench, instructions, JavaScript dependencies and native directory lock. Start it on demand with Electron's Node runtime, an ephemeral loopback port, a minimal environment and one hidden library per desktop profile. Do not use global service discovery. Serialize service replacement and wait for the previous process to exit. The CLI observes parent disconnect; startup failure or unexpected exit permits a user retry, never a fallback to another server.

```text
Board ChatSurface → built-in Agent → Rust Host authorization → Main MCP client
    → CLI /mcp → upstream WebSocket bridge → bound editor → CLI storage
```

Main supplies the official catalog to the foreground local Agent turn, not to a second chat. The existing MCP tool dispatcher admits only the embedded server's known tools and the captured turn, session, project-free scope, client and canvas. Capture precedes asynchronous prompt admission. Changing the target, disconnecting or aborting revokes access. The library alone has no target. Explicit selections of other MCP servers retain their original behavior.

Keep `pi-canvas://workbench` as an isolated gateway, not a static distribution. Only Main holds the child's HTTP bearer. Guest data requests and socket handshakes use a different ephemeral instance key, so delayed writes cannot follow a service replacement. Do not forward guest authentication, redirects, general networking, plugin execution, model administration or direct tool calls. Keep channel scripts in the sandbox. StarAI generation uses the existing per-request port. Main owns the decision to submit each request. Neither the CLI nor the guest gets the desktop login.

### Board-owned conversations and readiness

A conversation bookmark could neither distinguish a general chat from a board chat nor prevent two conversations from accidentally editing the same board. Start at the library with no chat. Reuse the Agent runtime and transcript storage, not the previous session. The Host records a board ID alongside the session in the existing transactional KV store. This avoids a second transcript store and lets forks and restarts retain ownership. No schema upgrade or heuristic conversion of mixed-purpose chats is necessary. A downgrade cannot recognize the new marker and may list those chats as ordinary tasks.

Only the named editor route with a matching current socket can request a binding. Main verifies the absence of an ordinary project, the board ID and the direct local Agent session before probing MCP discovery. This adds a round trip before enabling the composer, but avoids advertising a connection that only loaded the UI. Keep the document and editor selection while changing chats. Revoke the previous binding immediately and discard stale acknowledgements. The library and ordinary chats have no board target.

### Background turns

Hiding the canvas route restores ordinary navigation and closes admission for
new board prompts. An active turn or a pending media request keeps its original
iframe and client. The existing turn can still edit its board, submit authorized
generations and poll for completion. Main checks the turn, session, project,
client and board on the same paths as in the foreground. A hidden frame cannot
initiate manual generation. Reopening from any project reuses the mount and
revalidates the original chat without resetting the turn or its timers.
An idle exit releases the binding. Returning to the library, loading another
editor or losing the socket still invalidates it.

### Generation approval and withdrawal

The manual Generate action submits directly. A second desktop dialog used to repeat that action and interrupt work on the board. Because the workbench can run custom channel scripts, the shell checks the visible frame, focus and transient browser user activation for manual requests. For Agent requests, Main requires a live receipt from the authorized operation in the original chat and bound board. A failed receipt never falls back to manual generation. Both paths retain account, model, input and pricing checks. Normal charges apply without an additional billing prompt.

Users can withdraw Agent image and video requests during a five-second countdown before submission. Never retry a withdrawn request automatically. Once generation starts, cancellation is unavailable. The editor continues to receive the result even if the user stops the Agent turn. This keeps a paid result accessible while the canvas remains open. Recovery after destroying the editor or quitting the app is outside this guarantee.

### Canvas-specific Agent workflow

Tool descriptions alone cannot distinguish a request to discuss a shot, prepare a graph or render a deliverable. The ordinary Agent composes reviewed instructions based on the pinned CLI guide and workbench Agent. Editor, unavailable editor and closed canvas are separate runtime configurations. Hide competing built-in generators and their skills while the view is active. Keep unrelated tools, explicitly selected MCP servers and the user's persona. A missing target is not consent to render elsewhere.

For a verified editor turn, Main reads the creative section of the enabled
bundled `pi-desktop/manju-laoli` document and appends it to that turn's system
context. This narrow exception to on-demand loading makes direction available
before the first planning decision, including short follow-ups with no skill
keywords. Only the bundled file supplies text. Its standalone tool guidance
stays outside the canvas prompt. The existing prompt comparison invalidates
the runtime when the skill is toggled. No skill invocation is added to history.

The upstream editor accepts library IDs and reference keys, not desktop paths. Rather than adding another editor protocol, Main adapts two existing tool arguments for authorized file transfers. It can copy a requested node's stored original into session scratch. To return an edited file it issues a single-use reference for the current guest, which creates the asset and inserts it through the upstream tool. This preserves thumbnails and undo without giving the guest filesystem access. The vendor adaptation must be checked when upgrading the upstream media store. Prompt instructions guide editing and verification; they do not replace Host authorization or restrict arbitrary user-installed tools.

## Consequences

A local process and platform lock binding add packaging and lifecycle tests. In exchange, the current canvas, selection and assets use the official tools and file format. User MCP configuration, session permissions, ordinary model choice and the episode studio stay independent. Project selection previously hid saved boards and could replace a running editor. A profile now owns a single library independent of project selection. First open copies public content from the former CLI directories into a staging directory and publishes it by rename. Retaining those sources costs disk space but permits recovery. Host schema 37 detaches board sessions from ordinary projects after backup so existing chats cannot inherit project access. Earlier hosts require the pre-upgrade backup. The browser-only library and legacy project files remain untouched rather than being migrated or deleted. Use upstream exports to move canvases. The vendor script applies checked edits to a disposable upstream revision; review each anchor, the transport and native targets on upgrades.
