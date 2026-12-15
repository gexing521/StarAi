## Bidirectional transcript content window

- Updated desktop transcript rendering, Markdown and shared viewport observers to recycle measured plain content, controls and code highlights while preserving readable text and addressable rows. Fixed a subpixel late-layout shift by sizing the user body rather than its outer row.
- Reused reading samples and message-owned filename checks, including project invalidation and remote pane isolation. No history, IPC, permissions or persistence changes.
- In the 140-row Electron fixture, median rectangle reads for 24 negative wheel events fell from 6,006 to 492. After 12 round trips the transcript contained 907 instead of 3,445 DOM elements; collected JS heap was similar. See `docs/plans/2026-12-15-transcript-scrolling.md` for budgets and limits.
- 366 desktop tests, typecheck, build, lint and targeted navigation and interaction checks passed. Baseline comparisons reproduced the status-message, plugin lab and Rust size-check failures. No release or deployment.
