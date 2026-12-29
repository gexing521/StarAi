# Oh Story drama workbench implementation plan

**Goal:** Embed the short-drama production workspace from zenstory-ai/oh-story-dsh next to the active StarAI conversation.

**Architecture:** Adapt the MIT React boards and Markdown parser, not the DSH server. A lazy session-owned panel uses the existing project file, preview and chat boundaries. Edits and renders go through the owning Agent; the renderer never holds provider credentials or writes project files directly.

**Tech stack:** Electron, React, TypeScript, Vite, Node test runner.

1. Pin the client sources and license. Keep document projection, boards, canvas, timeline and job matching under `apps/desktop/src/features/drama/oh-story`. Check the document protocol and references with the fixture in `apps/desktop/test/drama-workbench.test.mjs`.
2. Connect `SidebarNavigation.tsx`, `WorkPanel.tsx` and `lib/work-panel-tabs.ts` to a session tab. Open a local project when necessary. Persist no new credentials, media URLs or chat content. Verify a selected shot, task approval, queue state and on-disk result in the embedded view.
3. Run `pnpm --filter @pi-desktop/desktop typecheck`, the targeted Electron, work panel and sidebar tests, localization tests, style and build checks. Use an offline window and a fake provider boundary, never the installed app or a real paid model. Record the scope, protocol and validation, then commit the feature on the fork.
