# Managed Infinite Canvas CLI Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the browser-only distribution with the pinned upstream local CLI and connect the normal desktop Agent to the visible editor over official MCP.

**Architecture:** Electron owns a private loopback CLI, a per-project storage directory and the isolated guest origin. The desktop Agent discovers tools from the upstream Streamable HTTP endpoint; the Rust Host remains the permission gate. No migration, deletion, standalone server registration or new chat.

**Tech Stack:** Electron, upstream v1.1.0, esbuild, React, Node test.

---

1. In `apps/desktop/test/infinite-canvas.test.mjs`, require `dist/index.mjs`, `dist/ui/index.html` and the target lock addon. Verify failure on the web archive. Update `scripts/vendor-infinite-canvas.mjs`, `scripts/infinite-canvas` and `apps/desktop/package.json` and rebuild from the pinned revision. Never download at runtime.
2. Replace the static `electron/main/infinite-canvas-protocol.ts` with the CLI application gateway. Verify authenticated HTTP, WebSocket, profile isolation, lock release and restart with temporary directories. Only allow storage and UI routes; keep process, proxy, plugin and model execution out of the gateway.
3. In `electron/main/ipc/agent-ipc.ts` and `electron/main/runtime/host.ts`, add the managed catalog to visible local Agent turns and resolve only matching, still-live calls. Verify that stale session, turn, client, canvas and project calls fail, including switches during discovery.
4. In `src/pages/InfiniteCanvasPage.tsx` and `src/features/app/AppShell.tsx`, preserve the same ChatSurface while showing the isolated workbench. Verify the actual CLI UI, default models, MCP edits, reload, visibility and independent studio via `node --test apps/desktop/test/{infinite-canvas,drama-studio,workbench-generation}.test.mjs`.
5. Update the ADR, specs and guide. Run `pnpm build:js`, desktop typecheck, `pnpm lint`, focused MCP/Host and renderer tests and `git diff --check`. No real providers. Stage explicit paths only and publish the validated fork commit.
