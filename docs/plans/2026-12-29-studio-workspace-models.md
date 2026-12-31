# Infinite canvas: first folder and model choices

Goal: choose a workspace explicitly, remember it and give canvas requests their own model choices without editing chat preferences.

1. Extend the offline AppShell fixture and request tests first. Cover picker cancellation, stale navigation, re-entry, model save/cancel/reset, episode creation, shot edits, rendering, queued prompts and normal chat isolation.
2. Keep the native folder picker and session-scoped file authority. Remember only confirmed local workspaces; reselect from the toolbar. Keep a bounded per-workspace preference record, separate from transient shot state. Use configured chat bindings, the account video catalog and supported image/voice IDs; distinguish an empty catalog from a legacy one.
3. Snapshot a typed binding at submission. Pass it through the desktop prompt and durable queue to the existing launch override. Validate the configured chat route in Main and bind media only to the active turn. Keep permissions, price checks and ordinary queue semantics. Do not infer a binding from prompt text or overwrite the session. Show actual model IDs on review. Keep music independent; provide speech and reference inputs on shots.
4. Run offline main/renderer and queue tests, typechecks, builds, localization, lint and architecture checks. Update studio usage, component and E2E specs, and record the change. No live providers, media charges or access to a running profile.
