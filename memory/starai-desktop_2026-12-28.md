## Recoverable macOS updates

- Electron Main now displays cancellable required-update progress before admission, offers the official download page after failure, and checks the previous handoff on the next launch to prevent restart loops. Windows NSIS keeps its existing retry/quit policy.
- Missing archives no longer close the running app. Failed interactive replacement attempts reopen the installed app when possible; passive quit never reopens it. Storage, permission and second-instance restarts defer passive installation. Settings and the banner explain required administrator approval in all nine locales.
- Verified 87 updater, release and shutdown tests, 1,568 shared and 32 localization tests, desktop build/typecheck, lint and isolated Electron progress and Settings probes on macOS arm64. The architecture guard still flags three pre-existing oversized Rust computer modules. No production release, policy change or real-user permission migration was performed.

## Phase 1 runtime recovery

- Agent Runtime preserves explicit worktree isolation across live and restored Task chains, including legacy arguments. Forked prefixes stay on the original provider. Child-only directory rules now reach the next model request.
- File execution waits for final call IDs, batch validation and Host admission. Read-only batches remain parallel. Request-only pruning protects unseen results, recalculates context usage and leaves the durable transcript intact. Approved plan restoration ends with execution.
- Electron group scheduling keeps earlier writes exclusive when a waiter cancels. Host Bash classification no longer substitutes for consent in Accept edits.
- Verified 2,330 runtime tests, 33 desktop group tests and 102 targeted Rust tests on macOS arm64. Runtime build and bundle, desktop typecheck, lint, offline file-batch, delegation and checkpoint E2E passed. A loopback model and real Host passed 16 worktree lifecycle checks; a separate conflict probe verified both sides reached the resumed child.
- Existing checks still report three oversized Rust computer modules and formatting differences in 19 Rust files. No new formatting differences were introduced in the two touched Rust files. No production provider or release was used.
