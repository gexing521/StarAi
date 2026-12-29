# StarAI desktop release policy

## Required releases

Packaged stable clients check the minimum version anonymously before opening business windows. They refresh every five minutes, on resume and on foreground activation (15-second foreground debounce). A missing or inconsistent response does not lower the last verified minimum. With no known policy, offline startup remains available. A verified rollback removes the restriction.

Main blocks new prompts, queue submissions, steering, compaction, group sends, avatar requests, live voice starts and scheduled dispatch, including remote-routed invocations. It does not gate provider requests: accepted turns may still use tools, submit or poll Studio operations, receive approvals, retrieve results and cancel.

## Windows delivery

Only a packaged Windows installation marked `piDistribution: installed` without a portable launch marker uses mandatory NSIS delivery. The minimum is not a download source. Use the packaged updater feed, normal integrity checks and configured cache. Reject prereleases and versions below the floor. Publish and verify a compatible feed **before** raising the minimum.

- Before admission, download and hand off silent installation and relaunch to `electron-updater`. Do not open the browser or start business services. Windows may still require administrator consent.
- While running, use the existing updater and stage in the background. Do not quit automatically. Install silently on normal exit or let the user explicitly restart. Closing to the tray is not an exit.
- On failure, offer retry or quit (close at runtime), not a browser fallback. A download alone never admits new work. Rollback disarms required delivery and restores the ordinary update preference.
- ZIP, portable and other unsupported distributions retain the existing manual required-update dialog. Older binaries retain their shipped behavior until upgraded.

## macOS delivery

- Select the engine from the installed build at both startup and runtime. Developer ID builds use Squirrel.Mac; at startup wait for native verification before quitting. Other eligible builds use the bundle replacement helper.
- Staging a replacement must preserve the installed ZIP and blockmap. Promote the ZIP only after a successful swap and any requested relaunch. Both direct and administrator-assisted swaps keep a rollback copy until the launch handoff succeeds. Relaunch in the original user's GUI session.
- Self-signing uses a temporary keychain registered only for the build. Delete that keychain, not a restored snapshot of the entire search list. A separate cleanup process watches for an interrupted build.

- Before admission, eligible installed macOS apps show a sandboxed progress window with installed and minimum versions. Closing it stops the wait and requests transfer cancellation. A missing, insufficient or unusable ZIP, cancellation or failed handoff offers Retry, Open download page and Quit (Close at runtime). Use only the fixed official download page. Opening it neither retries the installer nor admits the old version. Unsupported locations retain manual delivery.
- Before starting the bundle replacement helper, verify that the staged ZIP is a readable regular file. A failed check reports one updater error and returns failure without handing off, including on passive quit.
- For bundle replacement, record the running version in `userData/starai-mac-update-attempt` before handoff. Consume it on next launch. Reopening the same version shows recovery instead of an automatic restart loop; a changed version clears the hint without an error. The minimum is always checked independently. Explicit handoffs try to reopen the installed app on failure; a passive quit must not reopen it.
- A non-writable installation requires explicit restart and approval; the banner and Info row explain why normal quit will not install. During a storage, permission or second-instance relaunch, defer passive replacement. An already requested installer owns restart instead of Electron.
- Publish both architecture ZIPs and blockmaps before raising the minimum. The first migration from a 0.0.30 ad-hoc install is manual. A change of signing identity can require renewed macOS privacy grants.

## Request diagnostics

First-party session requests report `app.getVersion()` in `X-StarAI-Version`. The relay validates this optional diagnostic value, strips the header before forwarding, and exposes it only in admin request details. It is neither a login version nor an authorization signal. Anonymous policy checks do not include it.

## Acceptance scenarios

Use isolated profiles, test releases and a controlled policy endpoint; never change production policy for a test.

1. On Windows, start an obsolete NSIS installation. Verify one silent handoff, no browser, relaunch on an eligible version and preserved user data. Repeat with a missing manifest, insufficient version and corrupted download: verify retry and no admission.
2. Raise the floor during a running tool turn. Verify new local, remote and scheduled submissions fail, approval and result retrieval succeed, and staging does not quit the app. Exit normally and verify the upgraded version on next launch. Also test explicit restart.
3. Disconnect after enforcement, then restore a valid lower floor during staging. Verify offline enforcement, restored admission and no late mandatory installation. Repeat with manual preferences and a dismissed release.
4. Repeat on ZIP and portable builds: no forced NSIS installation. Check that older clients without a version header still work and that only administrators see valid reported versions.

Automated coverage: `apps/desktop/test/star-ai-{windows-boot,mac-boot,upgrade-boot,updater,version-policy,session}.test.mjs`, `apps/desktop/test/mac-adhoc-updater.test.mjs`, `apps/desktop/test/shutdown-permission-relaunch.test.mjs`, `node scripts/e2e-settings-scroll.mjs` and `node scripts/e2e-scheduled-dispatch.mjs`. Simulated boot tests do not replace installed-build smoke tests.
