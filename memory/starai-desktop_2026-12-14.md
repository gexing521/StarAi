## Built-in Grok Imagine video skill

- Registered `pi-desktop/starai-grok-video` with the desktop skill catalog and bundled resources. The general video model default is unchanged.
- Added preflight checks to the local GenerateVideo handler, normalized the short Grok model name and supplied 720p and a six-second default.
- Desktop typecheck and 47 targeted tests passed, including a simulated Studio submission and MP4 save. No release or paid request was performed.

## Native Grok aspect ratio candidate — distribution blocked

- Updated both video skills, native `GenerateVideo` validation and runtime guidance to send 720p with an explicit ratio (default 16:9). Retained signed-in Studio and local references. No relay changes or additional credentials.
- Both package typechecks, 72 desktop checks and one runtime registration test passed. Offline coverage includes the packaged example, portrait, square, local images and no retry after rejection.
- One authorized call through the installed client returned `INVALID_ARGUMENT` for the aspect ratio. No task ID or MP4 was returned. The installed client does not include this source change. Studio rejects explicit Grok ratios while the upstream requires one. Do not distribute as working or retry automatically.

## Managed chat session recovery

- Recover once from an explicit pre-dispatch `AUTH_TOKEN_EXPIRED` response. Share concurrent renewals and verify account, login session, revision and cancellation before replaying the serialized chat.
- Show managed session guidance instead of API key settings for managed chat authentication failures in all nine locales. Custom providers and Studio submissions are unchanged.
- Passed 106 desktop tests including local loopback streaming with a fixture relay, 31 localization tests and both package type checks. No live provider call or desktop release was performed.

## StarAI 0.0.16 release preparation

- Prepared the workspace versions, bundled model catalog and nine localized changelogs from the committed Grok and managed-chat fixes through `339f82af6`.
- Studio now accepts the three explicit Grok aspect ratios. Paid end-to-end video generation remains unverified; no additional generation is part of this release.

## Offline desktop document previews

- Fixed two chat-open paths: a project-only File Manager in temporary sessions and the generic binary fallback for Office documents. Local DOCX, PPTX, XLSX and PDF open in the host tab; Markdown, CSV and TSV also work without a project. Explicit destinations, project text editing and remote behavior stay separate.
- Added a main-window-only document read, limited Office/table parsing, offline PDF.js assets and read-only views. Word and PowerPoint use simplified layouts. Local Markdown skips network media and plugin block renderers. Explicit OS handoff creates independent typed copies for extensionless document blobs.
- On macOS arm64, the isolated sandboxed Electron probe covered local and project documents, page and sheet navigation, Chinese PDF CMap bytes, worker and image disposal, errors, late reads and session switches with no network requests. OS launches were intercepted. Desktop: 182 passed, one Windows-only skip. Shared: 1,500 passed; i18n: 31 passed. Production JS build, type checks and lint passed.
- Native Windows acceptance and installer testing remain outstanding. No release, live provider request or production configuration change was made.

## StarAI 0.0.17 release preparation

- Prepared the workspace versions and nine localized changelogs from the committed offline document preview fix `69aa0f8a7`. Refreshed and checked the bundled catalog (330 providers, 10,101 models).
- The release uses an isolated source checkout. Verify the published installers and update feeds before changing the two shared homepage version labels.

## StarAI 0.0.18 release preparation

- The v0.0.17 tag failed the CI unit test gate before packaging or publication. Leave the tag intact and move the nine unpublished preview notes to 0.0.18, following the last public release 0.0.16.
- Updated the Markdown inline image contract to require the offline network-path guard. The isolated Mermaid esbuild fixture now handles the PDF worker URL as a file like Vite. Neither change alters the shipped renderer. Rechecked the model snapshot against models.dev.

## Verify inferred chat filenames before linking

- Reproduced a clickable but ambiguous `order_service.go` in sandboxed Electron. The renderer now confirms inferred basenames through the owning local session's existing resolver, sharing the bounded queue and deduplicating up to 32 names across message blocks. Missing or ambiguous names keep their original formatting.
- Kept explicit links, paths, standalone previews and click-time resolution intact. No file permissions or IPC contracts changed.
- macOS arm64: verified the nested file opens at line 2, streaming reuse, lookup limits, remote pane isolation and delayed results across session switches. Desktop selection: 274 passed, one Windows-only skip. Production JS build, desktop typecheck, lint and diff checks passed. No release or homepage update.
