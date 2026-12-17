# Named team coordination implementation plan

**Goal:** Fix explicit requests to coordinate the group ending after one targeted response.

**Architecture:** Detect a single unambiguous coordination request in the current user's routing text. Schedule a bounded sequence in the existing main-process group loop, without changing saved settings, tool access, or attachment permissions.

**Tech Stack:** Electron main, TypeScript, Node test.

---

1. Reproduce the named MV lead with file chips in `apps/desktop/test/group-orchestrator.test.mjs`. Verify the original code only starts the named member.
2. In `apps/desktop/electron/main/services/group-router.ts` distinguish direct questions from explicit team coordination. Keep muted, ambiguous, restricted and multiple recipients narrow. Order the named lead first, then eligible peers, then a summary only with room. In `group-orchestrator.ts` reuse existing budgets, history, cancellation and error handling.
3. Run `node --test test/group-*.test.mjs test/creative-crew*.test.mjs` in `apps/desktop`, then `pnpm run typecheck` and build. Verify the full team, failed attachment reads, narrow targeting, stops and short budgets. Update the group participation and E2E specs, then commit and push the validated change on master.

## Result

The original mention plan finished immediately, even with an explicit coordination request. `group-coordination.ts` now builds one schedule from the user's chip-free text, resolved handles and eligible roster. A successful brief starts the peers without relying on generated handoff tokens. The existing run loop enforces speaker limits, independent same-round history and cancellation. The coordinator sees only the roster admitted by the start budget. Unknown braced IDs are unresolved mentions rather than open questions.

Validated on macOS against `0c4ac20b7` using local test providers and isolated Electron fixtures. The seven-member MV input with two inline file references yielded eight speaker starts in eight handoff stages or five discussion rounds. The unavailable MP3 retained its warning; no audio processing or export was attempted. Group, employee and creative crew tests passed (82), as did the shared suite (1530), shared build, desktop typecheck, style-token check and Electron build.
