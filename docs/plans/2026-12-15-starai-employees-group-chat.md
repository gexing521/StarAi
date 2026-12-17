# StarAI Custom AI Employees & Group Chat Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Evolve StarAI's existing user subagents into first-class Custom AI Employees (with persona/SOUL, dual-layer local knowledge + per-employee memory, model/thinking/tool permissions, and shareable import/export bundles) and add multi-employee Group Chats (direct `@mention` + lightweight intelligent routing across 4 collaboration modes, perspective projection, serial write-lock safety, and an Aurora-accented minimalist desktop UI).

**Architecture:** Extend existing `~/.agents/subagents/<id>.md` frontmatter and `sessions`/`messages` SQLite tables (schema `v34 → v35`) so existing subagents, S3 config sync, transcript scrolling, search, pinning, and compaction work with zero parallel silos. Run a dedicated `GroupOrchestrator` in Electron Main coordinating bounded turns over the existing agent sidecar, projecting group history per speaking employee, enforcing serial workspace write locks, and exposing read-only canonicalized local knowledge search/read over bound files/directories. Keep every new TS/TSX file under 800 LOC, every new Rust module under 1,000 LOC, and every CSS token inside `apps/desktop/src/styles/tokens.css`.

**Tech Stack:** Rust (`crates/host-core` SQLite v35 + `user_subagents` + canonicalized knowledge reader), TypeScript (`packages/shared`, `packages/i18n`, `apps/desktop` Electron Main + React 19 + Zustand + CSS design tokens), `@zip.js/zip.js` (`.starai-team.zip` bundles), Vitest, `node:test`, Cargo test.

---

## 0. Approved Product & Visual Design Summary

### 0.1 Core UX & Visual Direction
- **Monochrome layered chrome + StarAI Aurora duotone identity**: Keep StarAI's calm neutral desktop surfaces (`tokens.css`) untouched; use the 7 existing Aurora duotone tones (`cyan`, `indigo`, `violet`, `emerald`, `amber`, `rose`, `teal`) solely on employee rounded avatars, role badges, and `@mention` chips.
- **First-class Sidebar Entry & Native Session Integration**:
  - Add top-level **`AI 员工`** (`employees`) item in the sidebar navigation alongside New Chat / Scheduled Tasks / Plugin Market (also register in `SIDEBAR_MODULES`).
  - Both 1-on-1 employee chats (`session_kind = 'employee'`) and group chats (`session_kind = 'group'`) live natively in the session list; group rows display an overlapping avatar cluster (up to 3 avatars), member count, mode label, and live pulse indicator.
- **Employee Directory & 1-Second Group Creation (`EmployeesPage`)**:
  - Top row: **Starter Team Packs** (e.g., 产研设计铁三角、版本上线发布组、竞品与方案决策群) for 1-click group creation.
  - Card grid with category filter + search, 1-click **发起单聊**, **编辑档案**, **导出**, and multi-select checkbox; selecting ≥ 2 employees reveals a floating **Quick Group Creation Bar** (overlapping avatar cluster + optional group title + collaboration mode + `一键拉群`).
  - Top toolbar supports **新建员工** and **导入分享包 (`.starai-team.zip`)**.
- **3-Tab Employee Editor Drawer (`EmployeeEditorDrawer`)**:
  1. **身份与性格**：Display name, role title, category, Aurora tone/glyph picker, 1-line responsibility summary (used by group router), `SOUL` Markdown editor + starter templates.
  2. **专属知识与记忆**：Always-on core rules (bounded 8 KB total) + drag-and-drop bound local files/directories (MD/code/PDF/DOCX/XLSX/PPTX/CSV) with on-demand indexed search/read + per-employee isolated Markdown memory toggle (`~/.agents/employee-memory/<id>/`).
  3. **模型与权限**：Pinned model/provider + thinking level + fallback models + 3 semantic permission presets (`readonly` 只读顾问 / `edit` 协作编辑 / `auto` 全自动执行) + Skills & MCP server allowlists.
- **Group Chat Workbench**:
  - Header: Avatar cluster, group name, member count, 1-click mode pill (`自由讨论` / `接力协作` / `并行出方案` / `辩论评审`), collapsible right **Group Inspector** drawer (member list, leader badge, per-member mute toggle, auto-round cap 2/4/6, serial write-lock status, shared workspace & docs, export team template).
  - Compact member `@mention` strip beneath header (click to toggle `@mention`, supports multi-select).
  - Message rows: Employee avatar + name + role pill + model pill + route tag + collapsible tool summary + clickable knowledge citation chips (`PRD.md §2`) + hover action `@TA 接着说`.
  - Composer: `@` popup listing active group members (avatar, role, model), selected `@mention` chips, clear live routing hint (e.g., `未 @ 成员 · 当前「自由讨论」自动调度（上限 4 轮）`), instant Stop/Interrupt on user interjection.

### 0.2 Hard Safety & Reliability Guardrails
1. **Perspective Projection**: Before invoking employee `E`, project group history so only `E`'s prior replies have `role: "assistant"`; user messages and other employees' replies are formatted as `role: "user"` prefixed with `[姓名 · 岗位]: ...` (never forging system instructions).
2. **Bounded Autonomous Rounds**: Hard cap per user turn (default `4`, configurable `1..6`). User sending a new message or pressing Stop immediately aborts queued speakers and cancels active streams.
3. **Serial Write Lock**: Read-only employees (`readonly`) may run in parallel (up to concurrency `3`); any employee granted mutating tools (`Edit`, `Write`, `Bash`) acquires a per-workspace/per-group mutex so two employees never race on the same files.
4. **Canonicalized Knowledge Boundary**: Bound knowledge paths are canonicalized on read (`realpath`), rejecting symlinks escaping the declared root and capping per-read bytes (`64 KiB`) and directory walk entries (`2,000` files).
5. **Safe Import/Export (`.starai-team.zip`)**:
   - Export strips machine-specific absolute paths, credentials, API keys, and private employee memory; optionally bundles read-only knowledge files under `knowledge/<employeeId>/` (max 20 MiB per bundle, explicit size & extension checks).
   - Import shows a full preview dialog (profiles, bundled knowledge file list, requested permission tier, model mapping to current user's StarAI/custom models). Bundled knowledge extracts into `~/.agents/employee-knowledge/<employeeId>/` with path-traversal protection; any imported employee requesting `edit` or `auto` permission requires explicit opt-in confirmation and defaults to `readonly` unless approved.

---

## 1. Phase 1 Implementation Tasks (Bite-Sized TDD)

### Task 1: Shared Employee Profile & Group Chat Contracts (`packages/shared`)

**Files:**
- Create: `packages/shared/src/employee-profile.ts`
- Create: `packages/shared/src/employee-presets.ts`
- Create: `packages/shared/src/group-chat.ts`
- Create: `packages/shared/src/employee-bundle.ts`
- Modify: `packages/shared/src/subagent-definition.ts` (add optional employee frontmatter fields backwards-compatibly)
- Modify: `packages/shared/src/sidebar-modules.ts` (add `{ id: "employees", group: "navigation" }`)
- Modify: `packages/shared/src/types/sessions.ts` & `packages/shared/src/types/settings.ts` & `packages/shared/src/index.ts`
- Test: `packages/shared/src/employee-profile.test.ts`
- Test: `packages/shared/src/group-chat.test.ts`

**Steps:**
1. Write failing unit tests covering:
   - Parsing legacy `~/.agents/subagents/*.md` without employee fields yields valid defaults (`displayName = name`, deterministic `avatarTone` from the 7 Aurora tones, `permissionPreset` derived from tools).
   - Parsing full employee frontmatter (`displayName`, `role`, `category`, `avatarTone`, `avatarGlyph`, `permissionPreset`, `alwaysOnKnowledge[]`, `knowledgeSources[]`, `memoryEnabled`, `skills[]`, `mcpServers[]`) round-trips cleanly.
   - Group chat types (`SessionKind`, `GroupChatConfig`, `GroupCollaborationMode`, `GroupSenderSnapshot`, `GroupRouteMeta`, `GroupKnowledgeCitation`), validation bounds (`maxRounds` 1..6, member count 2..12), and perspective projection helper (`projectGroupHistoryForEmployee`).
   - `.starai-team.zip` manifest schema validation (rejects secrets, absolute paths, `..` traversal, oversized archives).
2. Run `pnpm --filter @pi-desktop/shared test` and confirm new tests fail.
3. Implement the modules cleanly (keep each file < 300 LOC) and export from `packages/shared/src/index.ts`.
4. Run `pnpm --filter @pi-desktop/shared build && pnpm --filter @pi-desktop/shared test` and verify 100% pass.
5. Commit: `feat(shared): add employee profile, group chat, and share bundle contracts`.

---

### Task 2: Rust `host-core` Extended Employee Registry & SQLite Schema v35

**Files:**
- Create: `crates/host-core/src/db/group_chat_migration.rs`
- Create: `crates/host-core/src/db/group_chat_migration_tests.rs`
- Create: `crates/host-core/src/employee_knowledge.rs`
- Modify: `crates/host-core/src/db.rs` (bump `SCHEMA_VERSION` 34 → 35, wire idempotent migration)
- Modify: `crates/host-core/src/db/schema.rs` (add `session_kind`, `employee_id`, `group_config_json` on `sessions`; `sender_employee_id`, `sender_snapshot_json`, `route_meta_json` on `messages`)
- Modify: `crates/host-core/src/user_subagents.rs` (persist & parse optional employee frontmatter fields backwards-compatibly; keep file < 1,000 LOC by placing employee metadata normalization in a child module `crates/host-core/src/user_subagents/employee_meta.rs`)
- Modify: `crates/host-core/src/sessions.rs` & `crates/host-core/src/rpc/` (expose `session.updateGroupConfig`, `employee.knowledgeIndex`, `employee.knowledgeSearch`, `employee.knowledgeRead` RPCs)

**Steps:**
1. Write failing Rust tests in `group_chat_migration_tests.rs` (v34 DB upgrades cleanly to v35 preserving existing sessions/messages; fresh DB initializes at v35), `user_subagents` employee metadata round-trip tests, and `employee_knowledge.rs` canonicalization/symlink-escape rejection tests.
2. Run `cargo +1.95.0 test -p host-core --locked group_chat_migration employee_knowledge user_subagents` and verify failure.
3. Implement v35 migration (`ALTER TABLE sessions ADD COLUMN ...`, `ALTER TABLE messages ADD COLUMN ...`), `employee_meta.rs`, `employee_knowledge.rs` (bounded directory scan + trigram/substring search + safe line-bounded read), and RPC handlers.
4. Run `cargo +1.95.0 test -p host-core --locked` and `cargo +1.95.0 fmt --all -- --check` and verify pass.
5. Commit: `feat(host-core): add SQLite v35 group chat schema, employee metadata, and local knowledge RPCs`.

---

### Task 3: Dual-Layer Local Knowledge Service & Per-Employee Memory (`apps/desktop/electron/main`)

**Files:**
- Create: `apps/desktop/electron/main/services/employee-knowledge-service.ts`
- Create: `apps/desktop/electron/main/services/employee-bundle-service.ts`
- Create: `apps/desktop/electron/main/ipc/employees-ipc.ts`
- Modify: `apps/desktop/electron/main/ipc/register.ts` & `apps/desktop/electron/preload/index.ts` & `apps/desktop/src/lib/api.ts`
- Test: `apps/desktop/test/employee-knowledge-service.test.mjs`
- Test: `apps/desktop/test/employee-bundle-service.test.mjs`

**Steps:**
1. Write failing tests for:
   - Always-on knowledge loader (enforces 8 KB budget, reads bound UTF-8/MD/DOCX/PDF/XLSX snippets via existing offline document parser).
   - On-demand `KnowledgeSearch` / `KnowledgeRead` local tool handler: returns bounded snippets + structured citation descriptors (`{ path, label, locator }`), blocks any path outside bound `knowledgeSources`, works for both text files and Office/PDF files via `document-preview` parsers.
   - `.starai-team.zip` export (strips absolute paths, secrets, memory; optionally packs selected knowledge files) & import (validates zip entries against zip-slip/oversize, extracts to `~/.agents/employee-knowledge/<id>/`, downgrades unconfirmed mutating permissions to `readonly`).
2. Run `node --test apps/desktop/test/employee-knowledge-service.test.mjs apps/desktop/test/employee-bundle-service.test.mjs` and confirm failure.
3. Implement both services and IPC handlers (`employees:list`, `employees:save`, `employees:exportBundle`, `employees:previewImportBundle`, `employees:confirmImportBundle`, `employees:pickKnowledgePaths`).
4. Re-run tests + `pnpm --filter @pi-desktop/desktop typecheck` and confirm pass.
5. Commit: `feat(desktop): implement dual-layer employee knowledge tools and shareable team bundles`.

---

### Task 4: Group Chat Orchestrator, Perspective Projection & Serial Write Lock (`apps/desktop/electron/main`)

**Files:**
- Create: `apps/desktop/electron/main/services/group-orchestrator.ts`
- Create: `apps/desktop/electron/main/services/group-router.ts`
- Create: `apps/desktop/electron/main/services/group-write-lock.ts`
- Modify: `apps/desktop/electron/main/ipc/session-ipc.ts` (support creating `employee` / `group` sessions, updating `groupConfig`, sending group messages with explicit `mentionedEmployeeIds`, and stopping active group rounds)
- Test: `apps/desktop/test/group-orchestrator.test.mjs`

**Steps:**
1. Write failing tests covering:
   - Explicit `@single` and `@multi` mentions bypass router and dispatch targeted employees (parallel in `discuss`/`parallel`, sequential in `handoff`/`debate`).
   - Unmentioned message invokes lightweight router with member roster + recent summary; respects `mutedIds` and `maxRounds` hard cap.
   - Perspective projection ensures employee `E` sees own turns as `assistant` and other members as `[Name · Role]: ...` `user` turns.
   - Serial write lock guarantees two employees with `edit`/`auto` permissions never execute overlapping write turns in the same workspace, while `readonly` employees still stream concurrently (up to cap 3).
   - User interjection or Stop immediately aborts pending queue and in-flight employee streams; single employee error emits isolated retryable error card without killing sibling replies.
2. Run `node --test apps/desktop/test/group-orchestrator.test.mjs` and confirm failure.
3. Implement `group-write-lock.ts`, `group-router.ts`, and `group-orchestrator.ts` (each < 400 LOC), wiring employee-scoped model/thinking/knowledge/memory/skills into sidecar turns and emitting streaming events with `senderEmployeeId`, `senderSnapshot`, and `routeMeta` (including knowledge citations).
4. Re-run `node --test apps/desktop/test/group-orchestrator.test.mjs` + `pnpm --filter @pi-desktop/desktop typecheck`.
5. Commit: `feat(desktop): add group chat orchestrator with intelligent routing, perspective projection, and write lock`.

---

### Task 5: StarAI Aurora Tokens, Sidebar Entry & Employee Directory UI (`apps/desktop/src`)

**Files:**
- Modify: `apps/desktop/src/styles/tokens.css` (add semantic Aurora employee avatar surface/border tokens for light + dark themes)
- Create: `apps/desktop/src/styles/employees.css` (strictly using tokens from `tokens.css` so `check-style-tokens.mjs` passes)
- Create: `apps/desktop/src/components/employees/EmployeeAvatar.tsx` (single avatar + overlapping `EmployeeAvatarCluster`)
- Create: `apps/desktop/src/components/employees/EmployeeEditorDrawer.tsx` (3-tab editor: Identity / Knowledge & Memory / Model & Permissions)
- Create: `apps/desktop/src/components/employees/EmployeeImportDialog.tsx` (bundle preview + permission confirmation + model mapping)
- Create: `apps/desktop/src/pages/EmployeesPage.tsx` (Starter Team Packs + category/search grid + floating Quick Group Creation Bar)
- Modify: `apps/desktop/src/components/Sidebar.tsx` (add `AI 员工` nav item + overlapping avatar cluster for group sessions + single employee avatar for employee sessions)
- Modify: `apps/desktop/src/features/app/AppShell.tsx` & `apps/desktop/src/stores/app-store.ts` (wire `employees` route and employee catalog state)
- Modify: `packages/i18n/src/locales/*/index.ts` (all 9 locales for employee & group chat strings)
- Test: `apps/desktop/test/employees-ui.test.mjs`

**Steps:**
1. Write failing UI contract tests (avatar cluster rendering, 3-tab editor state transitions, quick group bar appearing at ≥ 2 selections, import dialog permission guard, i18n key parity across all 9 locales).
2. Run `node --test apps/desktop/test/employees-ui.test.mjs` and `pnpm --filter @pi-desktop/i18n test` to verify failure.
3. Implement components, styles, sidebar integration, and all 9 locale catalogs.
4. Run `pnpm lint` (including `check-style-tokens.mjs`), `pnpm --filter @pi-desktop/desktop typecheck`, `pnpm --filter @pi-desktop/i18n test`, and `node --test apps/desktop/test/employees-ui.test.mjs`.
5. Commit: `feat(desktop): build AI Employees directory, 3-tab editor, import/export UI, and sidebar integration`.

---

### Task 6: Group Chat Workbench UI (`apps/desktop/src/features/chat`)

**Files:**
- Create: `apps/desktop/src/styles/group-chat.css` (using design tokens only)
- Create: `apps/desktop/src/features/chat/group/GroupChatHeader.tsx` (avatar cluster, mode switcher pill, member `@mention` quick strip, inspector toggle)
- Create: `apps/desktop/src/features/chat/group/GroupInspectorDrawer.tsx` (members, leader toggle, mute toggle, round cap 2/4/6, write-lock indicator, shared workspace/docs, export team button)
- Create: `apps/desktop/src/features/chat/group/GroupMentionPopover.tsx` (`@` mention multi-select popover in composer)
- Modify: `apps/desktop/src/features/chat/transcript/AssistantTurn.tsx` & `MessageRow.tsx` (render employee avatar/name/role/model/route header, knowledge citation chips, and hover `@TA 接着说` action while keeping bidirectional transcript recycling intact)
- Modify: `apps/desktop/src/components/Composer.tsx` (integrate `@` group mention chips, live routing hint bar, and group message send/stop)
- Test: `apps/desktop/test/group-chat-ui.test.mjs`
- Test: `scripts/e2e-group-chat.mjs` (isolated Electron E2E covering create employee → quick group → `@mention` + auto-routing → mode switch → citation chip → mute → import/export)

**Steps:**
1. Write failing tests for group header mode switching, `@mention` chip insertion/removal, employee message header & citation rendering (ensuring `session-message-presentation.test.mjs` and `gen-ui-card.test.mjs` remain green), and Electron E2E flow.
2. Run `node --test apps/desktop/test/group-chat-ui.test.mjs` and confirm failure.
3. Implement group header, inspector drawer, mention popover, transcript employee identity header, and composer integration.
4. Run full verification suite:
   - `pnpm build:js`
   - `pnpm --filter @pi-desktop/desktop typecheck`
   - `pnpm lint`
   - `node scripts/check-architecture.mjs` (confirm zero new oversized TS/Rust violations)
   - `node --test apps/desktop/test/employees-ui.test.mjs apps/desktop/test/group-chat-ui.test.mjs apps/desktop/test/group-orchestrator.test.mjs apps/desktop/test/employee-knowledge-service.test.mjs apps/desktop/test/employee-bundle-service.test.mjs apps/desktop/test/session-message-presentation.test.mjs apps/desktop/test/gen-ui-card.test.mjs`
   - `node scripts/e2e-group-chat.mjs`
   - `cargo +1.95.0 test -p host-core --locked`
5. Commit: `feat(desktop): add Group Chat workbench UI, @mention composer, and E2E coverage`.

---

## 2. Phase 2 Backlog (Deferred — YAGNI for V1)
- Visual custom SOP / DAG workflow builder beyond the 4 built-in collaboration modes.
- Per-group / per-employee cumulative billing & token budget hard-stops (Paperclip-style).
- Scheduled tasks targeting a specific employee group directly.
- Optional local semantic embedding index on top of the V1 filesystem/document knowledge layer.
