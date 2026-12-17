# StarAI Desktop — 2026-12-17

## Creative employee presets and motion comic direction

- Added ten specialists and two seven-member handoff crews (pixel music videos and short dramas / motion comics). Reuse four specialists. Verify membership after creation, allow partial installs to resume, and prevent incomplete teams. Extend the six original role prompts only when their saved instructions still match the original defaults.
- Ship sixteen 256×256 WebP portraits via versioned local resource names. Preserve personal images, recover missing files on cards and carry starter portraits across renamed team imports. No profile rewrite on startup.
- Added the default, switchable `pi-desktop/manju-laoli` Markdown adaptation of `lixiaoxiao9888-create/manju-laoli-skill` V8.2.0-SLIM at `d8a14da81277e163c2879b9f8d68d1680f01f4c8`, including MIT attribution. No external scripts or installers. Role design references: `msitarzewski/agency-agents` visual storytelling and `neopen/story-shot-agent`.
- Verified 118 Node/Electron cases and 15 shared tests, including the isolated employee gallery, seven-step routing, retry, shared members, skill loading and disablement. Shared and i18n builds, desktop typecheck, style tokens and desktop build passed. No paid video jobs, DMG or client rollout.

## Account directory bootstrap

- Paired with relay `b7a959a`: use one versioned account snapshot after sign-in, falling back only for the exact legacy missing-route response. Keep group filtering, manual defaults, thinking overrides and video preferences. Empty results are authoritative.
- Keep up to 200 display names in memory across host suspension. Only preview after matching identity; never bind from previews. Distinguish connecting, syncing, failure/retry, empty and no search results. Publish providers before session history, settings and onboarding finish. Record phase timings without account data.
- Local 200 ms/request simulation including authentication: four groups 611 → 412 ms, twelve groups 1009 → 402 ms (15 → 2 requests). Not production or Windows end-to-end timings. Verified 156 desktop Node/Electron cases including isolated onboarding and retry, 100 shared tests, shared build, desktop typecheck, style tokens and build. No release or installer generated.
