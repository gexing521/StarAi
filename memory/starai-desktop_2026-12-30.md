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
