# Bounded group context Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Bound each speaker's input without deleting the transcript, preserving the latest request and relevant decisions.

**Architecture:** Keep the host's bounded transcript reader. Retrieve same-group excerpts locally and apply per-model budgets before one-shot calls. Keep curated notes and controls in the existing group configuration, and derive explicit user decisions without additional completions.

**Tech Stack:** Rust, SQLite, TypeScript, Electron, React, Node test.

---

1. Add regression cases in `apps/desktop/test/group-orchestrator.test.mjs` for long history and oversized current requests. Run `node --test apps/desktop/test/group-orchestrator.test.mjs` and verify failures.
2. Add a group-scoped query in `crates/host-core/src/session_search.rs` with isolation and deletion tests. Use `cargo +1.95.0 test -p host-core --locked session_search`.
3. Normalize optional memory settings in `packages/shared/src/group-chat.ts`. Build the speaker context in `apps/desktop/electron/main/services/group-context.ts`; account for images, output reserve, recall, and distinct employee prompts. Bound supervisor requests. Re-run Node tests with mocked providers.
4. Add memory controls to `GroupInspectorDrawer.tsx` and message menus. Exercise persistence, editing, disabling and pinning in `apps/desktop/test/fixtures/group-workspace.tsx`. Build shared/i18n, run desktop typecheck, lint, tests and build. Document behavior and limits, then commit and push only this change.
