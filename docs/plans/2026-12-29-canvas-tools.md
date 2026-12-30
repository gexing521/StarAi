# Canvas model controls and tool recovery implementation plan

**Goal:** Choose an exact channel and reasoning effort in a compact dialog, preserve requested references, and always explain an incomplete operation.

**Architecture:** Keep the internal canvas tool boundary. Feed the selected profile into a bounded read/check/apply conversation. Perform only non-mutating repairs before the existing graph commit. Never retry submitted jobs, silently lower the source count, change the model or bypass a price review.

**Tech Stack:** Shared TypeBox contracts, pi-ai, Electron, React, Go multipart relay.

### 1. Reference fidelity

- Exercise `controller/media_generation_test.go`, `apps/desktop/test/{canvas-image,canvas-agent,star-ai-media}.test.mjs` against the existing one-image rejection and truncation.
- Update `controller/media_generation{,_execution}.go` and the desktop image, media and queue services. Preserve legacy single inputs. Use all ordered files and enforce local file, type, model, count, ratio and time limits before billing. Verify via `go test ./controller -run Studio` and Node transport tests.

### 2. Reasoning and tool execution

- Update `packages/shared/src/{canvas,types/agent}.ts`, desktop studio bindings, agent service, `packages/agent-runtime/src/canvas-agent.ts` and their tests. A tool may inspect the board and receive actionable validation feedback before a single apply. Limit calls, enforce cancellation, keep usage and do not replay side effects. Collect verified outcomes per job in the renderer.
- Run `pnpm --dir packages/agent-runtime exec vitest run src/canvas-agent.test.ts src/one-shot-complete.test.ts` and desktop model and queue tests.

### 3. Model settings and verification

- Replace long native lists in `apps/desktop/src/features/drama/StudioSettings.tsx` with a searchable, keyboard-accessible in-dialog picker, compact model rows and a reasoning segment. Show video reference limits and duration, distinguish text vs reference voice and keep draft/save/cancel/reset scoped to the project. Update `packages/i18n/src/locales/drama.ts` and test the actual dialog and rail in `apps/desktop/test/fixtures/drama-studio.tsx`.
- Update IPC, UI, E2E specs and guide. Run focused Electron, typecheck, builds, lint and diff checks. Test doubles only, no paid requests, production rollout or installed profile. Commit only these changes on each fork's master.
