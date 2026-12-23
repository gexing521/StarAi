## Group images and confirmation layout

- Removed the four-image history cap. Reserve current images first, then replay verified history within transport and model limits.
- Limit inferred answers to nearby choice lists. Display numbered, left-aligned choices in a scrolling region, keep the reply row stable and avoid duplicate waiting text.
- Verified nine-image replay, missing blob handling, group E2E, desktop typecheck, lint and build. Isolated Electron checks at 320, 500 and 760 px confirmed single-line reply actions, dismissal and exact option/custom submissions.

## Revert Astra persistent reasoning

- Removed the persistent reasoning toggle, loopback `/pg/responses` switch, IPC/runtime `PersistentTurn` wiring, localized strings and docs added in `80a30cceb` and `fae12a430` because upstream relay channels reject the hosted `clock` tool with HTTP 400.

## Embedded Computer planning

- Adapted Valen-Team/open-skydive v0.6.4 local navigation, guarded Find continuation and streaming pointer previews in `packages/computer-use`. The existing host still owns all input, permissions and Stop. Taking the wheel cancels the pending planner request.
- In the Page Down fixture with screenshots, two planning requests and one independent review became one independent review. This measures requests inside Computer, not real-device latency.
- Verified 121 package tests and 46 desktop tests including isolated Electron permissions and sidecar RPC, computer-use and desktop builds, desktop typecheck and repository lint on macOS arm64. Windows is covered by fixtures, not native device input. No live model or personal desktop was used.
