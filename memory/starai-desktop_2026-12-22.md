## Post-v0.0.25 group reliability and computer takeover

- Reviewed `c6520d65a..84fd16ab8`. Fixed seven reproduced regressions and scoped the collaboration-mode UI test to its own controls.
- Group learning now distinguishes global and project skills, compares the reviewed body again at write time, and keeps existing activation settings. Creating a document cannot overwrite another file.
- A human takeover invalidates decisions and remaining batch input, including when pause and resume happen inside a model call. The loop observes a new full frame before acting again.
- A busy direct or employee chat cannot be upgraded until settlement. Pending questions survive reload and restart using the existing group ledger and transcript IDs. The real Host omits Electron-only group turn IDs, so recovery also checks the original request, message and configuration.
- Group routines wait for earlier work and record the outcome against the admitted run. All-failed turns count toward automatic pause. Deleting the target preserves history and pauses its tasks; editing a missing target allows re-binding without enabling the schedule.
- Validation on the fork's `master` based on `84fd16ab8`: Host build and 106 selected Rust tests with toolchain 1.95.0, 185 package tests, repository lint, desktop typecheck and build, and `e2e-group-chat.mjs` / `e2e-scheduled-dispatch.mjs` passed. Isolated profiles and simulated providers only. No database schema change.
- The final desktop regression run passed 418 tests with no failures. One Windows drive-letter test was skipped on macOS. Together with Host and package checks, 709 tests passed; both isolated end-to-end scripts passed separately.
- Baseline limitations: the architecture check still reports the three unchanged Rust computer modules above the limit; strict growth against `84fd16ab8` is zero. Stable rustfmt reports existing repository differences; comparing the formatting deltas for each touched Rust file with the base found no new differences.

## Managed chat continuity across tool calls

- Base: `47ebbff1d` on `master`. The previous 209-second response completed normally; the following request failed before headers in about 75 ms. A fixture using the real account refresh and system SOCKS relay reproduced `UND_ERR_SOCKET: other side closed` when the old local listener disappeared. The historical port was not recorded, so this identifies a reproduced failure mode, not proof of the only possible cause of that incident.
- Main now keeps a listener and local bearer per login/account/provider/group. Model removals cancel only affected requests; a Host publication failure cannot grant additions or restore withdrawals. Logout, login replacement, shutdown and withdrawn groups close obsolete routes. Temporary discovery failure still suspends new calls.
- Added sanitized lifecycle and fault diagnostics. A user cancellation no longer reports a spurious pipeline abort; upstream aborts remain visible. No generic retry, tool replay, timeout, relay, schema or runtime policy changes.
- Baseline: 8 of 12 initial new cases failed before the production fix. Final coverage includes 17 refresh cases, the real system relay, isolated Host persistence, same-login renewal, cross-login revocation and failure handling. A short exploratory Host test deadline was insufficient; the isolated rerun and final combined run passed.
- macOS validation: 136 desktop tests (including isolated Electron and real Host), 120 agent-runtime tests and 12 Host tests passed, zero failures or skips. Host build and tests used Rust 1.95.0 locked/offline. Agent runtime build, desktop typecheck/production build, lint and diff checks passed. Architecture still reports only the three pre-existing Rust computer files above the limit, with zero oversized-file growth against `47ebbff1d`.
- Simulated upstreams only. No paid generation, replay of user work, company relay changes, packaging or release.

## Post-v0.0.25 review: routine ownership and interrupted visual checks

- Reviewed the changes from `v0.0.25` through `f9beb398a` on the fork's `master`. Reproduced a group disappearing from global search after a routine and direct reuse selecting that group after unbinding. Host list, detail and search now share the same projection. Unbound reuse selects only direct sessions in the matching project. No schema changes.
- Reproduced stale image submission during capture and the final Host check, plus a third review after two takeovers. Pending frames are discarded, issued reviews count toward the two-call cap, and a stale final verdict asks the user instead of confirming success.
- Fixed two out-of-site verification links blocking VitePress and the new managed-chat ADR title blocking the docs catalog. Full workspace build/typecheck, lint, docs check (563 pages), docs build and diff checks passed.
- macOS: 4,125 tests in five affected packages, 105 selected Host tests (Rust 1.95.0 locked/offline) and 589 desktop tests passed; one Windows drive-path case skipped. Isolated `e2e-group-chat.mjs`, `e2e-scheduled-dispatch.mjs` and `e2e-scheduled-workspace.mjs` passed on the resulting executable changes. Simulated model calls only; no device input or release.
- Architecture still flags three Rust computer files unchanged since `v0.0.25`; no oversized-file growth against `f9beb398a`. Stable rustfmt produced no new formatting differences on the changed Rust files relative to that base.

## StarAI v0.0.27 release preparation

- The Chinese account display now labels the balance as 余额. Goal acceptance exercises blocked turns at the retry limit instead of treating the first recoverable blocker as terminal.
- The v0.0.26 verification job stopped before packaging. Keep that tag intact and move the unpublished notes to v0.0.27 in all nine locales, directly after the last public release v0.0.25. Refreshed the shipped catalog (330 providers, 10,735 models).
- Replaced stale assumptions about topbar state reads, inline settlement callbacks and a separate Computer Use picker. Rendered controls and real turn waiters now cover active vs. unrelated turns, successful turns, failures and cancellation. No runtime workaround or release checks disabled.
- Node 24: build, desktop typecheck, lint, release preflight, 1,550 shared tests, 8 release script tests, 3 origin tests and two overlapping desktop selections (104 and 175 tests) passed. All six local failures from the old tag were covered by passing reruns. The pi-host suite passed 69 tests with one platform skip using official Node 24 instead of a relocated Homebrew executable.
