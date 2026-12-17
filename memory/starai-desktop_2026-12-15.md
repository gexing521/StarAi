## Bidirectional transcript content window

- Updated desktop transcript rendering, Markdown and shared viewport observers to recycle measured plain content, controls and code highlights while preserving readable text and addressable rows. Fixed a subpixel late-layout shift by sizing the user body rather than its outer row.
- Reused reading samples and message-owned filename checks, including project invalidation and remote pane isolation. No history, IPC, permissions or persistence changes.
- In the 140-row Electron fixture, median rectangle reads for 24 negative wheel events fell from 6,006 to 492. After 12 round trips the transcript contained 907 instead of 3,445 DOM elements; collected JS heap was similar. See `docs/plans/2026-12-15-transcript-scrolling.md` for budgets and limits.
- 366 desktop tests, typecheck, build, lint and targeted navigation and interaction checks passed. Baseline comparisons reproduced the status-message, plugin lab and Rust size-check failures. No release or deployment.

## StarAI 0.0.19 release preparation

- Prepared workspace versions, refreshed the bundled models.dev catalog (330 providers, 10,125 models), and updated all nine localized changelogs through `6963ea164` (verified inferred chat filenames, relay-pushed StarAI desktop config / Gemini 1M groups / recommended model flame badge / Studio defaults, and bidirectional transcript content recycling).
- Preserved unrelated local edits in `packages/agent-runtime/src/` outside the release commit and verified the release commit in an isolated clean worktree before merging to `main` and tagging `v0.0.19`.

## StarAI 0.0.20 release preparation

- The `v0.0.19` tag failed the CI unit test gate solely on a 20ms loopback `initialize` timeout flake in `apps/desktop/test/plugin-mcp.test.mjs` (`a remote MCP tool can run longer than the connection timeout`, 24.3ms on shared CI runner) before packaging or publication.
- Left `v0.0.19` intact, raised that test's timeout headroom (`connectTimeoutMs: 200`, `slowToolDelayMs: 400`, `callTimeoutMs: 2_000`) while keeping `slowToolDelayMs > connectTimeoutMs`, and moved the nine unpublished changelog entries to `0.0.20` following the last public release `0.0.18`.

## Custom AI Employees & Group Chat Workbench

- Delivered the full custom AI Employees & Group Chat iteration end-to-end across `@pi-desktop/shared`, `crates/host-core`, `@pi-desktop/i18n`, and `@pi-desktop/desktop` (plan: `docs/plans/2026-12-15-starai-employees-group-chat.md`).
- **Storage & Runtime**: Backward-compatible `EmployeeMeta` YAML frontmatter on `~/.agents/subagents/<id>.md`; idempotent SQLite `v34 -> v35` migration (`session_kind`, `employee_id`, `group_config_json`); lossless JSONL message attribution (`senderEmployeeId`, `senderSnapshot`, `routeMeta`, knowledge citations); canonicalized symlink-escape-proof local knowledge RPCs & offline DOCX/XLSX/PPTX/PDF extraction; isolated per-employee Markdown memory under `~/.agents/employee-memory/<id>/MEMORY.md`; shareable `.starai-team.zip` export/import with secret stripping, zip-slip defense, and elevated-permission downgrade guard.
- **Orchestration**: Added `GroupOrchestrator`, lightweight router, 4 collaboration modes (`discuss`, `handoff`, `parallel`, `debate`), perspective projection, explicit `@mention` bypass, hard round cap, instant user interjection/Stop, isolated sibling error handling, and `GroupWriteLock` serial mutex for mutating employees; enriched 1-on-1 employee sessions via `session-launch.ts`.
- **UI & i18n**: Added StarAI Aurora duotone employee tokens in `tokens.css`, top-level `AI 员工` sidebar nav & session avatar clusters, `EmployeesPage` with starter team packs & floating quick group bar, 3-tab minimalist `EmployeeEditorDrawer`, `EmployeeImportDialog`, and Group Chat Workbench (`GroupChatHeader`, `GroupInspectorDrawer`, `GroupComposerBar`, `GroupMessageChrome`) across all 9 locales.
- **Verification**: `@pi-desktop/shared` 1,514/1,514 tests, `@pi-desktop/i18n` 31/31 tests across 9 locales, `host-core` 217 targeted tests, 70 desktop tests (`employee-knowledge-service`, `employee-bundle-service`, `group-orchestrator`, `employees-ui`, `group-chat-ui`, `assistant-turns`, `session-message-presentation`, `gen-ui-card`, `app-store-sidebar`), `tsc --noEmit`, `electron-vite build`, `check-style-tokens.mjs`, and isolated real-binary E2E `scripts/e2e-group-chat.mjs` all passed. Preserved unrelated pre-existing local edits in `packages/agent-runtime/src/`. No release or deployment triggered.
