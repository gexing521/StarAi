# Desktop download page Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Put a matching installer and the corresponding first-run instructions in one view.

**Architecture:** Keep the existing static snapshot and native links. Enhance the published list in place, with local platform detection and an interactive capability illustration, not a client-side feed fetch.

**Tech Stack:** HTML, CSS, Canvas, JavaScript, Python publisher, Chrome.

---

1. Add a browser scenario in `scripts/desktop-downloads/test_page.cjs` to exercise OS selection, download-to-guide focus, switching examples, mobile layout, keyboard and script-free fallback. Run it against the old template and confirm it lacks this flow.
2. Update `scripts/desktop-downloads/index.html` without changing the update channel, counters or installer filenames. Use an ink backdrop, white text, cyan orbit and amber first-run prompts. Keep both Mac chips visible and move installation ahead of the illustration on phones.
3. Render a complete snapshot and verify all five links. Run the browser scenario and `python3 -m unittest discover -s scripts/desktop-downloads` including single-chip publication. Document the browser contract in `scripts/desktop-downloads/README.md`, check the diff, commit and verify origin/master.
