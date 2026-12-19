# Stage-based group tool permissions implementation plan

**Goal:** Give employees explicit ownership and exclusions, narrow group tools by discipline and stage, and preserve existing user profiles.

**Architecture:** Classify the configured job title, never personal names or IDs. Combine the job ceiling with scheduler-owned stages and existing grants. Use the same boundary for prompts and task boards. Preserve the stage on regeneration and distinguish a resumed worker from the opening brief. Direct chat receives scope guidance, not new runtime grants.

**Tech stack:** TypeScript, Node test, isolated host-core and simulated provider.

1. Add regression tests in `apps/desktop/test/group-tools.test.mjs` for ordinary handoff, explicit coordination, tool rejection, stage changes and replay. Run `node --test test/group-tools.test.mjs` in `apps/desktop`; confirm the old behavior fails.
2. Wire phase selection through the group router, employee turn and tool service in `apps/desktop/electron/main/services/`. Keep workers on existing approvals, and update execution fixtures and permission specs.
3. Validate with group tests, typecheck, build, lint, diff checks and `node scripts/e2e-group-chat.mjs`. Record results and push the validated change on master.
