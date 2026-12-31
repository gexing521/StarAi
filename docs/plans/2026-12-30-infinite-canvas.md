# Embedded Infinite Canvas Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the custom board, not the independent episode editor, with the upstream Infinite Canvas web application. Do not import or delete legacy data.

**Architecture:** Ship a pinned offline web build alongside the desktop resources. Mount a single isolated workbench on first navigation. The guest owns its library, IndexedDB, model channels and requests; it receives neither preload APIs nor a StarAI session.

**Tech Stack:** Electron, React, Vite, upstream pnpm workspace, Node tests.

---

1. **Pin the distribution.** In `scripts/vendor-infinite-canvas.mjs`, check the upstream revision, use its frozen web dependencies and package the Vite output and MIT license. Include `apps/desktop/resources/infinite-canvas.asar` in Electron Builder. Test the archive and the allowed URL set in `apps/desktop/test/infinite-canvas.test.mjs`.
2. **Isolate the frame.** Register the scheme in `electron/main/plugin-schemes.ts`, serve only package files and known SPA routes via `electron/main/infinite-canvas-protocol.ts`, and update frame CSP and permission checks. Test that guest storage works without native access.
3. **Replace navigation.** Route the sidebar to `src/pages/InfiniteCanvasPage.tsx` without a project dialog. Keep the episode action separate. Remove the custom editor, planner, filesystem services, IPC and their contracts. Test the actual upstream editor and independent studio path in the temporary-profile Electron suite.
4. **Preserve model defaults.** Seed the upstream channels from `CANVAS_DEFAULT_MODELS`. The desktop adapter sends content, not credentials, through a per-request port. Verify transport, cancellation, explicit approval and account changes against fixtures.
5. **Verify.** Run `pnpm build:js`, desktop typecheck, `pnpm lint`, focused Electron and contract suites, and `git diff --check`. Do not contact live providers. Update specs, ADR and guide with the deliberate storage break and validation results.
