## Shell classification, checkpoint restoration and macOS archive checks

- Host Core separates heredoc data from executable input, handles nested substitutions and arithmetic shifts, and checks native path spellings alongside decoded arguments. Known search patterns no longer trigger file warnings. Permission modes are unchanged.
- Agent Runtime shows validated Host tags in refreshed file headings and drops optional working state at the automatic compaction trigger. The CJK fixture fell from 46,762 to 39,712 tokens against a 44,236-token trigger.
- The macOS bundle updater reports one error and returns false for an unreadable staged ZIP before handing off to the installer.
- Verified 2,344 runtime and 35 updater tests. The Host suite passed 1,453 distinct tests in two batches after a timeout; one live marketplace test stayed ignored. A review path assertion failed with the macOS temporary-directory alias and passed under a canonical scratch root. Runtime build/bundle, Host build, Clippy, desktop typecheck, lint, offline context, tool admission and restart checks ran on macOS arm64. A loopback model and the bundled sidecar edited a real Host file using the refreshed heading without another model Read.
- The architecture check still flags three unchanged computer modules. Rust formatting differs in 18 existing files with no added formatting differences. No production model, release or administrator approval was used.

## Retire Star Command and Star Atlas in the desktop shell

- Removed sidebar entries, the settings switch, directory routing, group upgrades and links from existing chats. Scheduled tasks no longer refer to the retired dialog.
- Preserved stored profiles, group sessions and legacy preferences. Tested the legacy dialog only through an isolated fixture.
- Desktop typecheck, i18n build, 67 targeted desktop tests and 32 localization tests passed.

## Embed Oh Story in the desktop conversation

- Adapted the MIT client from `zenstory-ai/oh-story-dsh` at `30ed909dff448e93890f19e912dbe4733393be02` in `apps/desktop/src/features/drama`. Included the license in the packaged resources.
- Added a configurable sidebar destination and a lazy, session-owned tab for episode documents, shots, assets, canvas, sequence and jobs. Local file reads and media previews use the owning session. Edits, generation and assembly go through the existing chat and permission path.
- On macOS arm64 against `7ee21e9c9`, 181 targeted desktop tests, 32 localization tests and five sidebar contract tests passed. Desktop typecheck, lint and build passed. An offline Electron fixture covered the UI and simulated Agent responses; a separate test read real temporary files. No live provider, paid generation, release or installed profile was used.
- The architecture check still flags the same three untouched oversized Rust computer modules. No existing oversized production module grew.

## Make the studio the main creative surface

- Changed the active studio layout in `apps/desktop/src/features/app` and `features/drama`. The owning conversation can collapse or resize independently and returns for pending approvals. A dismissible shot chip scopes the next normal composer send without replacing drafts. Studio chat shows the brief with expandable request details.
- Added compact shot cards, readable canvas focus, in-place progress and bounded local profile storage. Reopen restores the cut, chosen versions, references, layout and session-specific view and job metadata without dispatching requests.
- In the offline macOS arm64 Electron fixture against `16e31fc62`, the same 12 shots at 1280 × 800 went from one complete card to six and 7.2 to 1.53 viewport heights. Canvas zoom went from 24% to 100%. Checked the 760px overlay, dark English canvas, permission visibility and reopen behavior.
- Passed 280 targeted desktop, 32 localization and five sidebar tests, desktop typecheck, production build, lint and diff checks. The architecture check still reports three pre-existing Rust computer modules. No paid provider, installed profile or release package was used.

## Move Infinite canvas below Plugin marketplace

- Renamed the studio entry in the sidebar and its visibility setting in all nine locales. Kept the studio tab title, navigation behavior and stored preference unchanged.
- Verified the Chinese label and adjacent order in Electron, with 26 desktop tests, 32 localization tests, five shared tests, typecheck and lint passing.

## Select an Infinite canvas workspace and models

- Require a native single-folder choice before opening a new canvas workspace. The toolbar changes folders or edits the four folder-specific defaults: `gpt-image-2.6-sunburst`, `minimax-h3`, `starai-doubao-seed-audio-1-5-reference` and `gpt-6.3-astra`. Exclude the withdrawn 768p route. Shot dialogue accepts a local image or recording and stays separate from music.
- Pass the selected route and model IDs through desktop prompts and queued turns. Resolve the active media model before Host authorization, keep the session worktree root, and leave regular chat preferences alone.
- Against `25d45eec0` on macOS arm64, 347 targeted desktop tests (including offline Electron), 67 Agent Host, 194 Host Runtime, 1,568 shared and 32 localization tests passed. Verified literal H3 submission with a mock transport and no live spend. Package builds, desktop typecheck and production build, lint and diff checks passed. Architecture checks still report only the three unchanged oversized Rust computer modules.

## Generate and revise images on Infinite canvas

- Replaced the automatic folder picker with a project dialog and dedicated Agent/auto canvas sessions. Kept the drama workflow behind an explicit switch.
- Added a canvas command rail, pending nodes, manual retry and reference-based variations. The main process checks the Host gate and saves new images under the session project’s Canvas folder without a chat turn.
- Passed 107 desktop tests including offline Electron, 1,568 shared tests and 32 localization tests, desktop typecheck, lint and production build. No paid provider calls.

## Upgrade Infinite canvas to a general canvas agent

- Added a bounded native CanvasApply tool in shared and agent-runtime. Discussion stays text-only; edits use node IDs, writing, selection, links and recent turns. This is not an external MCP server.
- Reworked the desktop canvas and command rail for writing, shots, linked media, batch edits, persistence, cancellation and manual retry. Kept the episode studio separate. Video and audio require an account-bound, single-use quote and Host authorization.
- Verified the changes on top of `d560f151a` with 112 targeted desktop tests (including the offline Electron user path), 3 canvas runtime tests, 1,568 shared tests and 32 localization tests. Typecheck, lint and production build passed on macOS arm64. No paid provider calls or installer build.

## Fix two-character video requests in Infinite canvas

- Reproduced rejection of a paired video plan and cancellation during same-session transcript refresh. Extended shared CanvasApply, the agent prompt, the desktop graph and the media queue to carry ordered image references through a single review and video submission.
- Kept single-source requests, account checks, Host authorization and the v1 board format. Missing or unsupported references block submission. Stopping a planner no longer also reports an instruction failure.
- On macOS arm64 against `7bb346422`, 62 desktop tests including isolated Electron, 14 runtime tests, 1,568 shared tests and 32 localization tests passed. Typecheck, lint and production build passed. The architecture check flagged only three unchanged Rust computer modules. No live model, paid video or installer was used.
