## Runtime release policy and Windows mandatory delivery

- Electron Main refreshes the minimum on interval, resume and foreground, guarding new task admission without rejecting accepted work.
- Installed Windows builds use the packaged NSIS feed for silent startup restart or background staging until normal exit. Added boot, retry, rollback and delivery tests.
- StarAI session requests report the running desktop version for admin request details. Anonymous policy checks remain separate.
- Follow-up: smoke-test installed Windows builds before release. No deployment or production policy change.

## AI employee group participation

- Fixed the three-member greeting case. Smart discussions now route collective greetings, introductions and polls to every unmuted member. Explicit mentions never fall through to unrelated employees. Follow-ups can invite missing voices; the supervisor can continue, summarize or finish based on actual replies.
- Preserved all four collaboration modes. Added Smart, Everyone and Mentions only policies, separate round and speaker limits, three-reader batches and serialized writers. Older groups use Smart, four rounds and twelve speaker starts by default.
- The header shows member progress and offers invitations and summaries. Mention shortcuts preserve drafts and attachments. Updated the shared contract, localized controls, component spec and conversation scenario.
- Verified on macOS arm64 with simulated providers, an in-memory host and isolated Electron UI: 75 desktop tests, shared and i18n suites, desktop typecheck, builds and lint passed. The architecture check still reports three unchanged oversized Rust computer modules. No live group messages, deployment or release.

## AI employee group image attachments

- Fixed image loss on group sends, edits and retries. The renderer and IPC now forward structured attachments, including image-only input. The main process validates attachments before replacing the original message and reuses the existing single-chat file access and image limits.
- Selected employees with vision support receive image blocks at the current input's attachment positions. Other models receive file references. The router sees text only, so a mention in an attachment filename cannot broadcast the image.
- History stores metadata and content-addressed references, not image payloads or temporary selection grants. Edits and retries can use the saved copy after the original file moves. Updated the component spec and conversation acceptance scenario.
- Verified exact PNG bytes at the local simulated provider stream and exercised send, edit and retry in isolated Electron. All 193 targeted desktop tests and 1,526 shared tests passed, along with desktop typecheck, shared and desktop builds, lint and diff checks. The architecture check still flags three unchanged oversized Rust computer modules. No live provider calls, real group messages, packaging or release.

## Group workspace, references and turn ownership

- Added a sidebar group-creation entry next to AI Employees and a shared guided picker. Groups can use a local photo or a generated identity across the session list, header and empty view. Existing groups need no migration.
- Moved mentions and progress into the measured Composer dock, scoped resizing to the conversation column and kept the inspector usable in narrow layouts. Matched the work-panel header to the conversation chrome (D686). Preserved group member and permitted project-file completion without enabling plugin triggers or slash commands.
- Replayed bounded, verified historical image blobs in their original turns. Supplied current structured file and line references through project-only Host Read checks, and resolved same-project session links. Employees remain tool-free. Missing content, fallback models and failures have localized notices instead of raw provider errors.
- Replaced writer serialization with batches of up to three employees using a shared round history. Fixed explicit handoffs, short-budget rotation, large rosters, two-person debates and the unserved-target list. Preserved thinking preferences when resolving a fallback model. Updated the component, design and conversation acceptance specs.
- Verified on macOS arm64 with an isolated Electron window, simulated providers and an in-memory host: 641 desktop tests across 80 files, 1,528 shared tests, 31 i18n tests, desktop typecheck, builds, lint, style tokens and diff checks passed. The architecture guard still flags the three unchanged Rust computer modules; unrelated local runtime edits were excluded. No live provider calls, user group messages, packaging or release.

## Account-scoped Studio video capabilities

- Added relay-driven model discovery and pricing, an independent video preference in Settings → Models, and preference validation on account refresh. An explicit empty directory disables generation; older relays keep four legacy models.
- Updated GenerateVideo, Studio multipart uploads and the bundled skill for local MP4/MOV references, mixed inputs and a free listModels query. No automatic paid retries.
- Verified 23 Node/Electron tests, 7 Rust provider tests, desktop typecheck and builds, and exact decoding of a Go catalog. No live generation, packaging or deployment.

## Vidu Q4 reference images

- Updated GenerateVideo and the bundled skill to require 1–10 reference images. Tested that a catalog minimum of one rejects text-only input before submission.

## AI group avatars

- Added one-click group icons to creation and settings via the existing avatar IPC, image model and storage. Use only the custom title for inspiration, with a generic team theme for blank or roster-style names.
- Preview before creation, merge into the latest saved settings, and retain upload and reset. Block duplicate submissions, surface failures and ignore late results on dismissal.
- Verified with simulated image generation and Electron group workspace interactions. No paid requests or installer release.

## Bounded group context and shared memory

- Added per-group 12K / 24K default / 48K estimated input budgets. Cap each speaker by its model window, reserve output space, and keep the latest request and prepared attachments intact. Bound supervisor requests separately and keep the local transcript.
- Reused the same-group SQLite index for explicit user decisions and related excerpts, once per enabled source per run. No extra model calls, background summaries or shared employee-private notes.
- Added editable pinned notes, selection and message menu actions, independent toggles, ignore and restore. Documented the internal RPC and group workspace scenarios. Tested with local mock providers, isolated host databases and Electron fixtures; no installer release.
