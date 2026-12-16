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
