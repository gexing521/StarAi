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

## Request diagnostics

First-party session requests report `app.getVersion()` in `X-StarAI-Version`. The relay validates this optional diagnostic value, strips the header before forwarding, and exposes it only in admin request details. It is neither a login version nor an authorization signal. Anonymous policy checks do not include it.

## Acceptance scenarios

Use isolated profiles, test releases and a controlled policy endpoint; never change production policy for a test.

1. On Windows, start an obsolete NSIS installation. Verify one silent handoff, no browser, relaunch on an eligible version and preserved user data. Repeat with a missing manifest, insufficient version and corrupted download: verify retry and no admission.
2. Raise the floor during a running tool turn. Verify new local, remote and scheduled submissions fail, approval and result retrieval succeed, and staging does not quit the app. Exit normally and verify the upgraded version on next launch. Also test explicit restart.
3. Disconnect after enforcement, then restore a valid lower floor during staging. Verify offline enforcement, restored admission and no late mandatory installation. Repeat with manual preferences and a dismissed release.
4. Repeat on ZIP and portable builds: no forced NSIS installation. Check that older clients without a version header still work and that only administrators see valid reported versions.

Automated coverage: `apps/desktop/test/star-ai-{windows-boot,upgrade-boot,updater,version-policy,session}.test.mjs` and `node scripts/e2e-scheduled-dispatch.mjs`. The simulated Windows boot test does not replace the installed-build smoke test.
