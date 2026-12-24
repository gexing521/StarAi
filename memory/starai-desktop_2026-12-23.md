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

## Resume a dismissed desktop update

- Reproduced the Automatic 0.0.25 → 0.0.27 check returning to available without downloading. Electron Main now rechecks the packaged feed on explicit retry, waits for cancellation to finish and respects a later dismissal. Scheduled checks and Manual mode do not resume the dismissed release.
- Settings → Info offers Download update for an available in-app release. The banner can show progress and Restart to update again in the same window. Added the action to all nine catalogs.
- Passed 40 updater tests, 31 localization tests, isolated Electron Settings E2E, desktop typecheck and build, and lint on macOS arm64. NSIS used simulated discovery and transfer, not a native installation. The architecture check still reports three unchanged oversized Rust files under `crates/host-core/src/computer/`.

## Star Agent and Star Team

- Unified the agent directory and team creation labels across all nine locales, including sidebar settings and dialog titles. Kept routes, saved data and team behavior unchanged.
- Passed 32 localization and 15 desktop tests, including the isolated Electron directory and team creation flow. Desktop typecheck, build and lint passed; both labels were present in the renderer bundle.
