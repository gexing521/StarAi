# ADR: A separate origin for the bundled Infinite Canvas web application

- Status: Superseded by [Managed Infinite Canvas CLI](managed-infinite-canvas-cli.md). The guest origin remains in force. The replacement decision governs generation approval.
- Date: 2026-12-30
- Supersedes the parent frame allowlist in [GenUI](gen-ui-inline-visualization.md) only. The GenUI guest remains unchanged.

## Context

The workbench runs user-configured channel scripts. Embedding it in the desktop renderer would give those scripts access to the native bridge.

## Decision

Open the upstream web release inside a cross-origin, sandboxed frame at `pi-canvas://workbench/canvas`. Package only the static site, not the CLI, server, desktop shell or a runtime installer. The protocol reads a fixed archive. Its document policy permits upstream model scripts and browser networking inside the guest, never inside the desktop renderer. Keep native permissions, Node, preload, StarAI credentials, workspace access and top navigation out of the frame. The only desktop capability exposed indirectly is a paid generation request: the shell checks the exact frame and origin, allocates its own request ID and relays content through a one-use message port. Main validates the selected model, uses the existing desktop account and requires a native confirmation before submitting. It never accepts caller-supplied destinations, file paths, prices, authorization or approval.

Use the upstream library, storage, user-entered channels and generation flows. This deliberately replaces the StarAI board format and its seven internal IPC methods. No import, conversion, fallback or deletion of old project files. The episode studio still uses its existing local project and host-authorized Agent; it is not a canvas backend.

## Consequences

A hosted page requires connectivity and changes without application review. The CLI would bind a local service with filesystem, plugin and process privileges. Importing the workbench into the main React tree would share the native bridge, styles and keyboard scope with third-party scripts. A pinned web build avoids all three, at the cost of a separate storage origin, web CORS rules and explicit vendor updates. Keep one instance alive while navigating to avoid tearing down outstanding saves. Backup and portability use the upstream export controls, not a StarAI session backup.
