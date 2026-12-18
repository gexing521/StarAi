## Group handoff: pasted briefs and audio references

- Reproduced a chip-only TXT/LRC/MP3 handoff where the prompt marked both the brief and audio unavailable. Group input now reads bounded, session-owned composer TXT/LRC pastes and passes validated audio references without text reads. Regeneration revalidates audio paths.
- Updated the group reference spec, handoff regression tests and isolated host E2E. Kept workspace reads scoped, file contents out of stored attachment metadata, and the existing tool permissions.
- Validation: 147 desktop tests, desktop typecheck and build, repository lint, diff check, and isolated group E2E with a real host and simulated model passed. No live providers or installed app were used.
