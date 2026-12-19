## Group handoff: pasted briefs and audio references

- Reproduced a chip-only TXT/LRC/MP3 handoff where the prompt marked both the brief and audio unavailable. Group input now reads bounded, session-owned composer TXT/LRC pastes and passes validated audio references without text reads. Regeneration revalidates audio paths.
- Updated the group reference spec, handoff regression tests and isolated host E2E. Kept workspace reads scoped, file contents out of stored attachment metadata, and the existing tool permissions.
- Validation: 147 desktop tests, desktop typecheck and build, repository lint, diff check, and isolated group E2E with a real host and simulated model passed. No live providers or installed app were used.

## Group decisions, Markdown routing and mixed file delivery

- Reproduced a handoff advancing past a closing decision list. Shared detection now pauses for direct decisions with options and routes the answer back to the asker, including the first stage. Keep routing markers out of display and copy, and ignore mentions in code and Markdown quotes without editing the user message.
- Group input accepts bounded UTF-8 composer pastes, distinguishes known containers and selected external files from text, and marks earlier references without reopening them. Updated the group UX and conversation scenarios.
- Passed 173 desktop tests, 11 shared group tests, shared build, desktop typecheck/build and repository lint. Media references are not decoded file contents.

## Employee job boundaries and group stage permissions

- Added job-specific responsibilities and exclusions to direct and group contexts without changing saved profiles. Group routing, task validation and tool dispatch now apply job and stage restrictions independently of employee names.
- Verified read-only opening and review, recovery of worker permissions on clarification, retargeting, explicit scope responses, board validation, approvals and media handling. Unknown job titles default to read-only in groups. Direct tools retain their existing policy.
- Passed 133 desktop, 17 shared and 31 localization tests, desktop typecheck/build and repository lint. No live model, paid generation or installer rebuild.

## Compact starter teams with a development seat

- Updated all five starter rosters to include one full-stack developer. Both creative teams have four members; product, release and decision teams have three. Handoffs end with the developer. Saved groups and the staff directory are unchanged.
- Cards show the ordered roster with portraits, names and roles, plus mode, count and lead. The isolated Electron journey checks all five creation actions, a failed installation and three layout widths.
- Passed 77 desktop tests, 6 shared tests, 31 localization tests, desktop typecheck/build and repository lint. No installer rebuild.

## Generated chat links and feedback

- `chat-links.ts` maps supported virtual output links to validated session file references before sanitization and preserves local source anchors. `Markdown.tsx` reports rejected destinations in local chat.
- Isolated Electron clicks covered three distinct HTML paths, a nested PDF, missing files and rejected traversal. Desktop typecheck, lint and build passed. The plain-text scanner benchmark passed in isolation after exceeding the threshold under parallel load.

## Versioned workspace links in scratch-only replies

- Recognize validated `qw-file://workspace/` outputs. A missing single versioned HTML link can use the final active HTML write followed by a successful preview of that path, subject to host verification in the owning scratch directory.
- Reproduced the stripped link and the subsequent missing-file failure separately. Verified the two-page retry with native Electron clicks, permission and ownership checks, desktop typecheck, lint and build.

## Cross-format output delivery and recovery

- Shared destination validation now feeds both runtime recovery and transcript reconciliation. Explicit creation requests that return virtual links without a potentially mutating tool share the bounded progress retry. Repeated missing delivery produces an error instead of a fabricated link.
- Removed the versioned HTML-only fallback. Missing supported relative and virtual links use same-turn changes, a host-verified preview, a confirmed candidate, or an optional unsent retry draft. No permission changes or history migration.
- Passed 1540 shared, 463 targeted runtime, 31 localization and 216 desktop tests (one Windows-only skip). Isolated Electron covered preview, cancel/confirm, draft and PDF paths. Desktop typecheck, lint, runtime bundle and desktop build passed.

## Use the standard StarAI chat path for Claude groups

- Removed group-specific client headers, prompt and metadata injection, and tool name translation from the desktop session. Local diagnostics and OAuth identity storage remain separate.
- Removed the managed Claude tool image override in provider binding. Updated provider specs and regression coverage for group parity, restart and streamed tool replay.
- Passed 110 StarAI desktop tests and 116 targeted runtime tests with local fixtures.

## Recover chat file references outside the composer snapshot

- Rebuild file hints from persisted tool events, verify full suffixes in managed roots, and use the deeper workspace listing for clicks. Ambiguous or partial results require user selection or an explicit extended search. Keep speculative basename checks conservative.
- Added optional foreground shell output receipts, document/media OS actions, and stale-owner and symlink checks. No history migration or automatic command replay. Replayed an older shell-edit turn with an absolute preview and confirmed the current file by digest.
- On master base `40bf503d6`, validated the desktop build, typecheck, lint, isolated Electron document and chat journeys, and scanner benchmark. Across the relevant suites 2,614 tests passed; one Windows-only test skipped. The separate architecture audit still reports three unchanged oversized Rust computer-use files.
- Re-linked existing dependencies offline from the frozen lockfile after a temporary source snapshot redirected local command shims. Confirmed no transient bin paths remained before the final desktop build.

## Directed group handoffs and fast decisions

- Route a short approval to the proposed owner, keep ordinary questions paused, and terminate rejected cross-role writes locally. A new worker uses its own permissions; rejected arguments are not replayed.
- Prefer the live high-concurrency DeepSeek V4.1 Flash chat grant for Smart discussion and unresolved handoff decisions. Retain worker pins, explicit addresses and custom providers. No live model or paid API was used.
- On master base `ba95fc39a`, 121 desktop group and employee tests, 12 shared tests and 17 runtime tests passed. Desktop build, typecheck and lint passed. Three isolated file-transfer cases passed again after an offline Host rebuild with Rust 1.95.0.
- Updated the smoke fixtures to select Ask and seed a real revision before refreshing it. All 23 offline checks passed; two live checks were skipped. The separate architecture audit still reports three unchanged oversized Rust computer-use files.

## Flash decision timeout

- Increased the Flash request deadline from five to ten seconds for Smart discussion and Handoff. Worker requests, manual cancellation and fallback are unchanged.
