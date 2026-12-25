## Star Command and Star Atlas

- Star Command now starts from a goal, with direct launch or an editable assignment preview. Templates and manual drafts remain available. Star Atlas organizes experts by specialty and folds repeated roles without merging profiles.
- Added cancellable planning and first-send validation in Electron main. The existing task board schedules work, checks project output changes and requires a separate read-only lead to review and deliver. Stop and Continue reuse the run ledger.
- Updated IPC, UX and E2E specs. On macOS arm64, the desktop regression suite passed 309 tests, the focused UI and scheduling run passed 35 tests, and an isolated Host/sidecar test verified actual file writing and read-only review with simulated completions. Shared group tests (15), i18n tests (32), desktop typecheck, build and repository lint passed.
- The repository-wide architecture guard still reports three unchanged Rust files under `crates/host-core/src/computer` above 1,000 lines. No architecture exemptions were added. No paid provider was used.

## Built-in Agent execution guidance

- Replaced the generic Agent preflight checklist in `packages/agent-runtime/src/mode-prompts.ts` with execution sections from OpenAI Codex `rust-v0.180.0` and adapted Default mode to StarAI's Agent and `asktool`. Kept host permissions, the desktop persona and other modes intact. Included the source notice in desktop resources.
- The runtime build and 2,278 tests passed, including the Agent → Plan → Agent request path. Headless smoke passed 23 checks and skipped the two live model checks. No production operation or latency comparison was performed.
