## Astra persistent reasoning

- Added the localized, single-task infinity switch for supported foreground GPT-6.3 Astra conversations. No change to fixed defaults, queued tasks or Fast mode controls.
- Routed managed requests through authenticated `/pg/responses`; preserved the hosted clock, encrypted reasoning and ordered output across tool continuations without fixed effort, priority or automatic deadline renewal.
- Passed JS build, desktop typecheck, lint, Electron composer selection, 103 runtime and 87 desktop checks. Fixture upstream only; no packaged release or paid model run.

## Group images and confirmation layout

- Removed the four-image history cap. Reserve current images first, then replay verified history within transport and model limits.
- Limit inferred answers to nearby choice lists. Display numbered, left-aligned choices in a scrolling region, keep the reply row stable and avoid duplicate waiting text.
- Verified nine-image replay, missing blob handling, group E2E, desktop typecheck, lint and build. Isolated Electron checks at 320, 500 and 760 px confirmed single-line reply actions, dismissal and exact option/custom submissions.
