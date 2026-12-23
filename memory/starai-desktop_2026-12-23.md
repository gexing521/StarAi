## Astra persistent reasoning

- Added the localized, single-task infinity switch for supported foreground GPT-6.3 Astra conversations. No change to fixed defaults, queued tasks or Fast mode controls.
- Routed managed requests through authenticated `/pg/responses`; preserved the hosted clock, encrypted reasoning and ordered output across tool continuations without fixed effort, priority or automatic deadline renewal.
- Passed JS build, desktop typecheck, lint, Electron composer selection, 103 runtime and 87 desktop checks. Fixture upstream only; no packaged release or paid model run.

## Group images and confirmation layout

- Removed the four-image history cap. Reserve current images first, then replay verified history within transport and model limits.
- Limit inferred answers to nearby choice lists. Display numbered, left-aligned choices in a scrolling region, keep the reply row stable and avoid duplicate waiting text.
- Verified nine-image replay, missing blob handling, group E2E, desktop typecheck, lint and build. Isolated Electron checks at 320, 500 and 760 px confirmed single-line reply actions, dismissal and exact option/custom submissions.

## Composer model picker reasoning footer

- Converted `.composer-model-thinking-menu` into a bounded flex-column layout so only `.composer-model-list` scrolls and the reasoning footer stays pinned without pushing the effort slider below the fold.
- Unified `∞` persistent mode and fixed thinking levels into one footer header + 26px control track (`HelpIcon` for off-state explanation, in-place status pill when enabled with zero vertical jump, and dedicated cyan persistent chip styling).
- Verified with desktop typecheck, Biome + style-token lint, composer model/thinking contract tests, Electron `test:e2e:composer-model-selection`, and isolated light/dark/compact viewport captures.
