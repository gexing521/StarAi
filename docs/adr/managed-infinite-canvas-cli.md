# ADR: Managed Infinite Canvas CLI and turn-scoped MCP

- Status: Accepted
- Date: 2026-12-30
- Supersedes [Embedded Infinite Canvas](embedded-infinite-canvas.md) for deployment, data ownership and Agent interaction.

## Context

The browser build owns an IndexedDB library and does not publish the upstream server's editor bridge. A separately installed MCP server would operate on another workspace. A private DOM automation or operation protocol would duplicate upstream validation, undo and asset handling.

## Decision

Bundle the pinned upstream CLI, workbench, instructions, JavaScript dependencies and native directory lock. Start it on demand with Electron's Node runtime, an ephemeral loopback port, a minimal environment and a profile directory scoped by local project identity. Do not use global service discovery. Serialize service replacement and wait for the previous process to exit. The CLI observes parent disconnect; startup failure or unexpected exit permits a user retry, never a fallback to another server.

```text
StarAI ChatSurface → ordinary Agent → Rust Host authorization → Main MCP client
    → CLI /mcp → upstream WebSocket bridge → visible editor → CLI storage
```

Main supplies the official catalog to the foreground local Agent turn, not to a second chat. The existing MCP tool dispatcher admits only the embedded server's known tools and the captured turn, session, desktop project, client and canvas. Capture precedes asynchronous prompt admission. Closing the view, changing the target, disconnecting or aborting revokes access. The library alone has no target. Explicit selections of other MCP servers retain their original behavior.

Keep `pi-canvas://workbench` as an isolated gateway, not a static distribution. Only Main holds the child's HTTP bearer. Guest data requests and socket handshakes use a different ephemeral instance key, so delayed writes cannot follow a project switch. Do not forward guest authentication, redirects, general networking, plugin execution, model administration or direct tool calls. Keep channel scripts in the sandbox. StarAI generation uses the existing per-request port, account checks and native paid confirmation. Neither the CLI nor the guest gets the desktop login.

## Consequences

A local process and platform lock binding add packaging and lifecycle tests. In exchange, the current canvas, selection and assets use the official tools and file format. User MCP configuration, session permissions, ordinary model choice and the episode studio stay independent. Each project can hold multiple canvases. A project path change selects another library. The browser-only library and legacy project files remain untouched rather than being migrated or deleted. Use upstream exports to move canvases. The vendor script applies checked edits to a disposable upstream revision; review each anchor, the transport and native targets on upgrades.
