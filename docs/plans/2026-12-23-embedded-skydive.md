# Embedded Open Skydive planning implementation plan

**Goal:** Reduce time to first feedback and planning round trips for Computer on macOS and Windows, without adding a second application, model account or input path.

**Architecture:** Adapt Valen-Team/open-skydive v0.6.4 (Apache-2.0, `803652aff4b231e18d2056546c87d454b7727094`) in `packages/computer-use`. Bind a plan to a single observation and call. Local commands and complete model responses feed the same loop; a streamed prefix is an overlay hint only. Electron supplies the existing model stream and platform. Only host-core can send input.

**Tech stack:** TypeScript, Electron Main, Vitest and node:test with synthetic observations and provider events.

### 1. Reproduce unnecessary waits

- Add user-path coverage in `apps/desktop/test/computer-use-service.test.mjs` and loop cases in `packages/computer-use/src/loop.test.ts`. Assert `act → review` rather than `plan → act → plan → review` for an exact shortcut with pixels; assert `move → final reply → act` on streamed input.
- Run `pnpm --filter @pi-desktop/computer-use test` and `node --test apps/desktop/test/computer-use-service.test.mjs`. Establish the missing behavior before changing production code.

### 2. Integrate the planner

- Adapt the anchored bilingual subset of `src/local.mjs` and `src/fast.mjs` into `packages/computer-use/src/skydive-planner.ts`. Bind scroll, shortcuts and explicit quoted targets through the existing validation. For find-and-type, require a fresh, newly focused native find field in the same scope. Drop continuations on interruption, refusal, missing evidence or scope change. Never infer commands from the screen.
- Adapt first-candidate observation and cancellation from `src/planning-turn.mjs` and `desktop/action-stream.mjs`. In `packages/computer-use/src/loop.ts` and `apps/desktop/electron/main/computer-use/service.ts`, connect cumulative text to a scoped, read-only pointer preview. Do not dispatch partial JSON. Keep independent goal review, budgets, cancellation and fallback planning on the conversation provider.
- Extend `apps/desktop/resources/licenses/open-skydive-NOTICE.txt`. Keep the bundled Apache license and upstream revision links; do not bundle the upstream desktop shell, speech runtime or provider clients.

### 3. Validate and deliver

- Run the computer-use build and test suites, desktop typecheck, desktop computer-use and sidecar fixtures, lint and diff checks. Use no live providers, personal windows or real input.
- Update `docs/spec/03-runtime/computer-use.md`, the tools/workspace acceptance catalog and traceability, and record the decision and verification. Commit only the validated changes on the StarAI fork's `master`, confirm the remote base and push normally.
