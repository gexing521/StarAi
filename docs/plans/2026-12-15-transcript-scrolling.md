# Transcript scrolling implementation plan

**Goal:** Keep long history readable in both directions without losing navigation, selections, live output, disclosure state or editing.

**Architecture:** Separate the loaded history and addressable marker window from the expensive rendering window. Recycle only measured, reconstructible content, with a lightweight readable fallback. Keep the existing pre-paint paging owner and target selectors. Do not change IPC or storage.

**Tech Stack:** React, TypeScript, browser observers, Node tests and the isolated Electron transcript fixtures.

---

### 1. Reproduce and instrument
- Extend `scripts/e2e-transcript-history-loading.mjs` to count layout reads and full row queries, verify offscreen recycling and re-entry using `node scripts/e2e-transcript-history-loading.mjs --manual-smoke`. Record the unmodified renderer's results first.
- Exercise width, selection and boundary changes in `apps/desktop/test/transcript-content-observer.test.mjs`. Confirm the regression against the old implementation.

### 2. Recycle measured contents
- Implement shared boundary notifications and invalidation in `apps/desktop/src/lib/transcript-content-observer.ts`. Update `apps/desktop/src/features/chat/transcript/TranscriptProse.tsx` and history rendering in `AssistantTurn.tsx`. Keep the tail, state owners and search targets addressable; never replace an unknown size by an estimated spacer.
- Run `node scripts/e2e-transcript-prose-state.mjs` and the scrolling fixture. Expect preserved interactive state and bounded rendered rows.

### 3. Remove redundant hot work
- In `useTranscriptHistoryPaging.ts` and `useTranscriptScroll.ts`, reuse the current reading anchor for bookmarks and observe topology changes instead of full rescans. Keep same-delivery resize repairs.
- Scope immutable Markdown preparation reuse and reduce session subscriptions; avoid persistent cross-session caches. Test in `apps/desktop/test` and keep filename resolution scoped to its owner.

### 4. Validate and ship source
- Run `node --test apps/desktop/test/transcript-*.test.mjs`, `pnpm --filter @pi-desktop/desktop typecheck`, and targeted Electron history, reading, minimap, disclosure and render suites. Compare like-for-like scroll probes and review `git diff --check`.
- Update transcript UX and ADR notes. Stage only these changes, commit on the fork's master and verify the pushed SHA. No production deployment.

## Implementation and measurements (2026-12-15)

The scroller shares boundary observers and wakes affected shells rather than
measuring the full page every wheel frame. Paging tracks inserted and removed
row subtrees. Bookmarks reuse a valid reading sample. Plain user rows, ordinary
prose and completed host controls now recycle in both directions. Code keeps its
source and copy button. The window retains preparation and bounded verification
results, not a second global cache. A skipped Chromium row can report an
intrinsic estimate and empty `innerText`; the measured window therefore owns
layout for these rows. Equal action-bar and placeholder widths avoid a remount
loop. The full Desktop exposed a 0.390625px drift when variable padding
exceeded a fixed user row height. Measuring and fixing the inner column instead
leaves outer spacing responsive to layout changes. See ADR 0130 for trade-offs.

### Electron comparison

`node scripts/e2e-transcript-history-loading.mjs --manual-smoke` on macOS arm64,
24 native wheel events per direction during a held page. The `count` field is
the next page total; the table uses the number of addressable rows before that
page completes. Baseline: `8fda17dbf` with counters. Candidate: median work
over three consecutive runs, with the range of per-burst frame-gap p95 values.

| Rows / wheel delta | Rectangle reads, before → after | Full message queries, before → after | Candidate p95 (ms) |
| --- | ---: | ---: | ---: |
| 40 / -120 | 2515 → 559 | 49 → 8 | 33.3–41.7 |
| 40 / +120 | 2130 → 385 | 39 → 4 | 29.5–32.6 |
| 140 / -120 | 6006 → 492 | 46 → 8 | 33.3–34.0 |
| 140 / +120 | unavailable → 414 | unavailable → 3 | 25.1–25.7 |

The instrumented baseline stopped at the third burst on the existing 100ms
p95 limit. All 12 final bursts passed; maximum frame gap 65.7ms. An earlier
development run reached 508ms on a single frame, so the final sample is not
a guarantee against stalls. The three-page journey read cursors 1000, 900 and
800 with at most 0.03125px drift. The resource fixture kept 1–8 of 33 ordinary
prose regions mounted across collapsed, expanded and long-answer variants.

A separate diagnostic held the second request at 140 rows and jumped to 10%,
50%, 90%, 50% and 10% of the scroll range for 12 trips. At the same endpoint,
`.thread-content` descendants dropped from 3,445 to 907 and action bars from
140 to 13. After forced GC, renderer JS heap from trip 1 to 12 was 19.77 →
20.15 MiB before and 19.86 → 20.24 MiB after. This shows fewer DOM elements,
not a material heap reduction or a bound on process memory. History, shell
count and a single intersecting reply can still grow.

### Verification

366 targeted desktop tests, desktop typecheck, build and repository lint passed.
Electron covered paging, position restoration, minimap, disclosure, completion,
anchor repair, editing, copying, selected text, search, resize, code, table and
Mermaid state. The same user file required one verification across re-entry;
project and owner changes invalidated it, and the remote pane made no lookup.

`manual-transcript-desktop.mjs --interaction-smoke` with the existing release
Host and a fresh 1,000-message fixture passed in isolation after a CDP timeout
on a previous run. Native input crossed the first page (61 → 140 rows), all
six reading crops matched pixel for pixel, and the return to latest had 195
samples with visible rows and 1px of tail drift. No timeout was extended.

The following failures were reproduced on `8fda17dbf` with the same tools:

- `e2e-transcript-render.mjs`: three access-status assertions for 401/403;
  render, runtime slot, smooth text and long history passed.
- `e2e-plugin-ui-slots.mjs` using the existing release Host: 21/24 before
  stopping at a missing autocomplete item. Both builds reported the same
  Escape focus, composer toolbar fit and `#` suggestion failures.
- The architecture guard reported the Windows, test and macOS Rust computer
  modules over 1,000 lines. No assertion or size limit was relaxed.
