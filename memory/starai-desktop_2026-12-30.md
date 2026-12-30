## Replace the desktop board with Infinite Canvas

- Embedded the pinned `basketikun/infinite-canvas` web workbench as a local sandboxed origin. The sidebar opens the upstream library without a project or chat. Removed the old editor, planner, board IPC and storage services without touching existing user files. Episode projects remain separate.
- Seeded the upstream StarAI group with the existing text, image, video and reference-voice defaults. The desktop mediates generation through the signed-in account with native approval; credentials, paths and native APIs stay outside the frame.
- Verified the JS build, desktop typecheck, lint, shared and localization tests, and 145 targeted desktop tests. An offline Electron profile exercised text editing, persistence, project isolation, the four model defaults, a simulated assistant reply and the episode studio. No paid provider requests were made.

## Redesign the desktop download page

- Updated the snapshot template in `scripts/desktop-downloads` with an OS picker, visible three-step installation guidance, first-run notices and five interactive product examples. Kept native installer links and the script-free fallback. No publisher, package, feed or statistics changes.
- Ran the Python origin tests and Chrome fixture tests for desktop, narrow screens, keyboard interaction, downloads and disabled scripts. Used a scratch-only `playwright-core` installation because the project did not provide the browser runner.

## Animate the download showcase

- Removed the retired team entry and copy from `scripts/desktop-downloads/index.html`. The four remaining examples keep manual selection while the ring flows independently, with pause, reduced-motion and offscreen handling.
- Chrome fixture scenarios passed for desktop, mobile and script-free fallback, including canvas motion and pause/resume checks. Three publisher/statistics tests passed. Compared the five links and guide markup with the previous snapshot.

## Replace the static workbench with the managed Infinite Canvas CLI

- Bundle the pinned CLI, UI and native directory lock. Authenticate the private loopback service and scope its storage and media to the local project. Leave earlier Web and StarAI board data untouched.
- Retain one ordinary conversation beside the editor. Discover the 13 official MCP tools for a visible editor and bind calls to the admitted turn and exact editor. Preserve StarAI account and generation approval boundaries.
- Verified the Agent sidecar and Rust Host round trip with an offline provider, the actual editor and generation fixture in isolated Electron, and startup and shutdown from a macOS arm64 app bundle. Windows/Linux packages and live billing were not exercised.

## Teach the ordinary Agent the Infinite Canvas workflow

- Adapt the upstream CLI and editor instructions for selection, references, editable generation flows, status checks and verified delivery. Suppress standalone generation tools in the canvas view and restore them in ordinary chat.
- Extend the managed MCP adapter with bounded original export and one-use file placement. The editor registers returned image, video and audio files without receiving native paths.
- Verified offline provider requests across view changes, real Electron media placement and reload, file scope and revocation. No paid requests.

## Follow the StarAI color scheme in Infinite Canvas

- The bundled CLI UI uses the embedding window's resolved color scheme before first paint and on live changes. Ignore old workbench color preferences without deleting them. Keep the grid and image controls.
- Reproduced the light-shell/dark-canvas mismatch in isolated Electron. Verified asset and editor colors, live system changes and an active selection across a theme switch.

## Open and connect the conversation canvas in one click

- Enter the editor directly, create a blank board on first use or after deletion, and remember manual choices per local conversation without splitting the project's asset library. Keep existing boards accessible through My canvases.
- Separate process, mount and socket identities. Wait for the opening editor on an immediate prompt, adopt the visible draft on first send and reject obsolete targets on switches or cancellation.
- Verified the real offline Electron editor and menu, immediate commands, saved edits, draft adoption, project changes, deleted boards and the Agent/Host/MCP round trip with a fixture provider. Build, typecheck, lint and 268 targeted desktop tests passed. The architecture check still reports three existing Rust computer modules above the line limit.

## Give each canvas its own Agent conversations

- Open the library without adopting a chat or creating a blank board. Show the assistant only in a verified editor. New chats keep the same board, examples are editable drafts, and closing restores the prior chat.
- Persist ownership in Host KV on creation and fork, not in a conversation bookmark. Exclude board sessions from ordinary project tasks, recents, search, tray and empty-task reuse. Leave older mixed-purpose chats and boards intact.
- Reproduced `CANVAS_CHANGED` on strict null parameters. Omit top-level null placeholders, reject different board IDs, and require Host ownership and MCP discovery before reporting a connection.
- On macOS arm64 against base `9111fe012`, 181 targeted desktop tests (including isolated Electron and the offline fixture-provider round trip) and 18 Host tests passed. JS and Host builds, desktop typecheck, lint and Clippy passed. No live provider or paid generation. Repository-wide architecture and Rust formatting checks still report pre-existing issues.
