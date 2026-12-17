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

## Automatic employee roster and role routing

- Seed all 16 starter profiles locally before the first window. Record completed IDs, retry failed items and respect subsequent deletions. Preserve same-name files and manual settings. Migrate only canonical previous defaults once, checking the profile, body and document revision before updating the effort.
- Default to `xhigh`. Route five technical roles to GPT-6.3 Astra top, seven visual/product roles to Claude Opus 5.5 Quick, three writing/audio roles to Gemini 4 Neon stable, and research to DeepSeek V4.1 Flash at the highest authorized effective multiplier for that model. Shared live selection for direct sessions, speakers and user delegates; no account-specific pins written. Manual choices take priority.
- Validated on local macOS against base `9b5ac242f`: 115 desktop cases including isolated Host and Electron, 1530 shared, 31 i18n and 19 Host employee cases passed. Verified upgrade, deletion, account change, suspension and bindings; the catalog resolved `xhigh` for GPT/Claude/Gemini and `max` for DeepSeek. Desktop typecheck, style checks and build passed. No paid calls, relay changes, release or installer generated.

## Named group coordination

- Fixed the one-reply stop on an explicit request to a named coordinator. Schedule the brief, eligible peers in roster order and an optional review inside the existing turn and concurrency limits. Ordinary mentions stay targeted; muted or disabled leads, restrictions, ambiguous names and unresolved braced IDs cannot open the group. No saved settings, file permissions or tool grants changed.
- Reproduced the MV request before the fix. Afterward, inline LRC and unavailable MP3 fixtures yielded eight starts (director, six peers, director), across eight handoff stages or five discussion rounds. Tested short budgets, stale responses, stops, interjection, failed briefs and failed peers. The warning is independent of scheduling; group chat cannot render or save an MP4.
- Local macOS validation against `0c4ac20b7`: 82 desktop tests including isolated Electron and Host, 1530 shared suite cases, 2058 schedule combinations across both creative crews, shared build, desktop typecheck, style tokens and Electron build passed. No live provider, paid media generation, release or DMG.

## Group employee tool execution and default permissions

- Group speakers on tool-capable models now run a bounded provider loop (8 rounds / 16 calls per start) under the real group session's permission policy; one-shot completions and the router stay tool-free. Calls dispatch only through the Rust Host or registered local handlers, validated against the offered schema, with per-session queueing, cancellation and no side-effect replay.
- All sixteen starters and new employees default to the highest employee preset (`auto`); a one-time guarded migration upgrades only unchanged previous starter defaults. Custom tools, manual downgrades and session approval modes are preserved; `createEmployee` without tools falls back to `auto`.
- Local macOS validation against `e9206029b`: 1530 shared, 31 i18n, 190 Host runtime, 2235 agent runtime, 139 desktop Node/Electron cases (16 rerun after the final store fix) and 46 Rust Host cases; desktop/shared/runtime typechecks and electron-vite build. No live provider, installer or release.

## Studio video generation deadline

- Raised the shared video deadline to 60 minutes (61 minutes for the local tool wrapper). Image requests still use three minutes.
- Shared build and all eight desktop media tests passed, including controlled-clock deadline checks. A simulated 11-minute job returned the original MP4 without resubmission. The separate HappyWan 480p / 4s live check succeeded on the installed client.

## Group chat review rounds (vs. AutoGen, Magentic-One, LangGraph, CrewAI, MetaGPT, ChatDev, SillyTavern, LobeChat)

- Round 1 `5e35daec6`: fixed tool-queue Stop, aborted preparation leaving orphan rows, unclosed memory tags, three regenerate defects, unlocalized errors, leaked timers and swallowed errors. Added streamed replies, in-place member regenerate (Host `session.replaceAssistantMessage`), router reasons and a per-message token budget.
- Rounds 2-3 `8160070f8`, `81c09a93a`: run state survives renderer reload; in-memory Continue for stopped or budget-cut runs; echo detection ends repetitive discussions; member reordering; stale continue and summary routing fixed.
- Round 4 `cbc432c38`, `49f2fab8d`: idle watchdog for one-shot completions; `@user` questions pause the group and route the answer back; stalled discussions close with the leader's summary.
- Round 5: failed, retried and stopped attempts (replies and routing) now spend the token budget through `group-usage.ts`; the router reads the first balanced JSON decision. Three new tests fail on the previous code and pass now.
- Not done (needs persistence or wider scope): reply versions/branches, composable termination conditions with wall-clock timeout, persistent checkpoints. Known unrelated failures: `bounded-history-mutations.test.mjs` (missing `employees-api` mock), architecture check on three existing Rust files, two Rust path-permission tests.

## StarAI Audio in the built-in MCP market

- Added `starai-audio` first in the shared catalog. No custom source, automatic installation, account credential reuse or migration. The user supplies a key for the HTTP Authorization header. The install sheet and bilingual guides distinguish free previews from paid generation.
- Updated settings and E2E specs. The isolated Electron market test covers a disabled global record, a separate project install and rejection of an empty key. Shared build, 82 MCP tests and 45 desktop tests passed. Market host E2E passed 5/5 on retry after a handshake timeout (macOS, base `1039d3fa5`).
- Local Go/SQLite fixture with the desktop client and official SDK verified catalog/import equivalence, four tools, 301 voices, preview, rejection without confirmation and private task results. No live paid call or desktop release.

## Native audio generation (implemented, not released)

- Built in `GenerateAudio` alongside video, removed the bundled market entry and preserved saved MCP records. Added account binding, Host authorization, explicit cost confirmation, reference checks, free voice search and previews, polling, read-only recovery, private file downloads and inline playback and saving for audio and MP4. Group chat requires full Agent permissions and allows one paid audio attempt per request.
- Passed: runtime 471, Host bridge 8, shared MCP 82, desktop Node 231, group tools 11, Rust 1.95 permissions and dispatch 2, market E2E 5/5 (macOS, base `f4e156e98`). Desktop typecheck, configured Biome checks, style tokens, Electron build and Host debug build passed. The architecture check still fails on three pre-existing oversized Rust files under computer.
- No live desktop UI, paid request, packaging or release. Deploy the enterprise server `14da4f1` before releasing the desktop client.

## Schema-filled Studio audio calls

- Fixed the Electron audio handler misclassifying approved generation as a voice search. Keep empty searches free, recognize filled preview and recovery selectors, and retain model-specific controls, confirmation and conflicting-input checks.
- Five regression cases failed before the fix. On macOS (base `16762fdab`), 51 focused tests and the native group audio Host test passed. Desktop typecheck, build and configured Biome checks passed. Local form replay verified all three Seed requests and the exact MP4 bytes. An isolated Electron run confirmed that only approved requests reached the sign-in gate. These checks do not assert paid generation or release.

## Audio catalog compatibility and 0.0.21 release preparation

- Reproduced two failed free model lookups with nonempty placeholders in fields with minimum lengths. Recognize the catalog prompt, media and ID sentinels only when listing models. Keep real mixed actions invalid and paid generation unchanged.
- Both cases failed before the fix. All 26 desktop audio tests passed after it. Isolated Electron replay with a mock transport sent exactly two catalog GETs, no generation POSTs and no file requests.
- Aligned workspace, Rust and application versions at 0.0.21, updated nine changelogs and both READMEs, refreshed the models.dev snapshot (330 providers, 10,184 models). Release documentation preflight passed.
- Release checks caught stale test fixtures for employees, sidebar destinations, cancellation and Rust formatting. Updated those checks, removed two backdrop blurs and a conflicting scrollbar override, and repaired the audio ADR and documentation indexes.
- macOS arm64, base main `a420ca8c3`, Node 24.24.0 (Homebrew Node 26 cannot be relocated), Rust 1.95 with canonical temporary paths: build, typecheck, lint, 549-page documentation validation, 134 focused tests and Host tests (1,426 passed, one ignored) passed. The final desktop run passed 5,863 tests with four skips; only the native context-menu focus probe timed out on a locked screen. The same probe passed before locking. No test was disabled.
