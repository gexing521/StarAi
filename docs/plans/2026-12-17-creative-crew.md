# Creative employee packs and director skill implementation plan

**Goal:** Make a pixel music video and a short drama production crew available to every StarAI desktop user, with portable portraits and a bundled director workflow.

**Architecture:** Extend shared starter presets and the existing team installer. Give every starter a versioned, packaged image via the guarded avatar transport, not an account URL. Preserve custom profiles. Load the reviewed Markdown adaptation only on demand via the existing built-in skill registry.

**Stack:** TypeScript, React, Electron, Node tests, WebP.

1. Add failing coverage for team membership, profiles, portraits and default skill discovery/disablement.
2. Specify shared shot IDs, evidence, asset continuity, beat timing, constraints and handoffs. Keep old IDs stable. Verify the shared build and tests.
3. Package the sixteen original portraits. Exercise a clean account, partial installation, custom avatars and unavailable media. Check packaging boundaries.
4. Adapt the MIT-licensed director workflow with attribution and no upstream executables, auto-download or silent paid actions. Verify activation and off switches.
5. Check desktop build, typecheck and scoped regressions. Record the work, commit only task files on master and verify origin.
