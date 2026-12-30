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

### Conversation entry and readiness

Opening the library first gave the ordinary Agent no editor to operate on. Opening the project's most recent board instead could edit another conversation's work. Keep the shared project library and remember the last verified board ID separately for each local conversation. The upstream workbench waits for hydration, matches the ID against its own library and otherwise creates and flushes a blank canvas. Consume the automatic entry on navigation so that explicit library visits remain possible. Older installations have no bookmarks; their boards remain available through the library.

Distinguish the lifetime of a CLI process, an editor mount and a document socket. Retain the same editor on a simple hide and restore. Only an explicitly materialized home draft can transfer its mount to a newly created session in the same project. A prompt sent during startup can wait for the first matching editor on that entry. This adds a bounded wait, not permission to follow later navigation. Confirm the named frame's route and the current client snapshot, not a DOM element or the existence of a bookmark.

### Canvas-specific Agent workflow

Tool descriptions alone cannot distinguish a request to discuss a shot, prepare a graph or render a deliverable. The ordinary Agent composes reviewed instructions based on the pinned CLI guide and workbench Agent. Editor, unavailable editor and closed canvas are separate runtime configurations. Hide competing built-in generators and their skills while the view is active. Keep unrelated tools, explicitly selected MCP servers and the user's persona. A missing target is not consent to render elsewhere.

The upstream editor accepts library IDs and reference keys, not desktop paths. Rather than adding another editor protocol, Main adapts two existing tool arguments for authorized file transfers. It can copy a requested node's stored original into session scratch. To return an edited file it issues a single-use reference for the current guest, which creates the asset and inserts it through the upstream tool. This preserves thumbnails and undo without giving the guest filesystem access. The vendor adaptation must be checked when upgrading the upstream media store. Prompt instructions guide editing and verification; they do not replace Host authorization or restrict arbitrary user-installed tools.

## Consequences

A local process and platform lock binding add packaging and lifecycle tests. In exchange, the current canvas, selection and assets use the official tools and file format. User MCP configuration, session permissions, ordinary model choice and the episode studio stay independent. Each project can hold multiple canvases. A project path change selects another library. The browser-only library and legacy project files remain untouched rather than being migrated or deleted. Use upstream exports to move canvases. The vendor script applies checked edits to a disposable upstream revision; review each anchor, the transport and native targets on upgrades.
