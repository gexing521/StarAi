# StarAI desktop directory bootstrap implementation plan

**Goal:** Reduce post-login requests without exposing stale permissions or blocking the picker on session history.

**Architecture:** The relay returns an account-bound published model snapshot. Main validates the version and account, reuses existing classification and publication, and provides a read-only preview from the host's saved directory after identity confirmation. The renderer separates synchronization from search and publishes providers first.

**Stack:** Go/Gin/GORM, Electron, TypeScript, Zustand and React.

1. Exercise desktop filtering and group authorization using the relay's existing display fixtures. Add one grouped abilities query and a protected desktop bootstrap route. Keep old endpoints unchanged. Run Go controller/router/model tests and build.
2. Cover one-request discovery, explicit unsupported fallback and invalid responses in `star-ai-session.test.mjs`. Reuse the existing session and catalog parser; preserve manual selection and video preferences.
3. Test account-safe preview and failure recovery in `star-ai-startup.test.mjs`. Send only display names, stages and durations, never access material. Keep suspended providers inaccessible.
4. Update `catalog-slice.ts` and the model list. Verify pending, retry and search in an isolated renderer with slow auxiliary calls. Check i18n, typecheck, styles and desktop build.
5. Document protocol and E2E behavior, record both changes and verify both master pushes. Deployment and packaging are separate.

## Validation record

Implemented against desktop base `cce89a151` and relay `b7a959a`. Host suspension intentionally erases model arrays, so Main extracts a bounded display-only list before discarding the prior directory and releases it only after matching authentication. No new persistence or Host RPC. The isolated Electron onboarding probe covers preview, retry, empty and search; provider tests hold back history and replay late reads after sign-out. All 156 desktop checks, 100 shared checks, typecheck, style validation and build passed on macOS ARM64. Windows and production timing remain unmeasured.
