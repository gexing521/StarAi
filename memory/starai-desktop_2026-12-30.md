## Replace the desktop board with Infinite Canvas

- Embedded the pinned `basketikun/infinite-canvas` web workbench as a local sandboxed origin. The sidebar opens the upstream library without a project or chat. Removed the old editor, planner, board IPC and storage services without touching existing user files. Episode projects remain separate.
- Seeded the upstream StarAI group with the existing text, image, video and reference-voice defaults. The desktop mediates generation through the signed-in account with native approval; credentials, paths and native APIs stay outside the frame.
- Verified the JS build, desktop typecheck, lint, shared and localization tests, and 145 targeted desktop tests. An offline Electron profile exercised text editing, persistence, project isolation, the four model defaults, a simulated assistant reply and the episode studio. No paid provider requests were made.
