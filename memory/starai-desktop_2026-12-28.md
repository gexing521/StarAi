## Recoverable macOS updates

- Electron Main now displays cancellable required-update progress before admission, offers the official download page after failure, and checks the previous handoff on the next launch to prevent restart loops. Windows NSIS keeps its existing retry/quit policy.
- Missing archives no longer close the running app. Failed interactive replacement attempts reopen the installed app when possible; passive quit never reopens it. Storage, permission and second-instance restarts defer passive installation. Settings and the banner explain required administrator approval in all nine locales.
- Verified 87 updater, release and shutdown tests, 1,568 shared and 32 localization tests, desktop build/typecheck, lint and isolated Electron progress and Settings probes on macOS arm64. The architecture guard still flags three pre-existing oversized Rust computer modules. No production release, policy change or real-user permission migration was performed.
