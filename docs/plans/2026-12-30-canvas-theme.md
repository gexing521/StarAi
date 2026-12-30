# Canvas theme synchronization implementation plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Keep the embedded workbench in the desktop's resolved light or dark mode without reloading the editor.

**Architecture:** The shell already sets `color-scheme` for manual, system and plugin themes. Use Chromium's embedded color preference for first paint and the upstream theme store, without adding IPC or copying plugin styles into the guest.

**Tech Stack:** Electron, CSS color-scheme, matchMedia, Zustand, Node test.

---

1. In `apps/desktop/test/fixtures/infinite-canvas.mjs` and the drama fixture, check the asset page, live editor, selection and reload with opposite saved preferences. Run `node --test apps/desktop/test/drama-studio.test.mjs` against the old bundle.
2. Update `scripts/infinite-canvas/embed-cli.mjs` and rebuild `apps/desktop/resources/infinite-canvas.asar` with the pinned vendor script. Retire the guest theme switches, keeping grid and image controls.
3. Repeat the Electron test and theme checks. Sync the UX spec and guide. Verify `git diff --check`, commit the explicit paths, push the fork, and verify a fresh ARM64 disk image.
