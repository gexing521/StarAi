import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));
const { buildTranscriptEntries } = await import("../src/lib/assistant-turns.ts");

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("buildTranscriptEntries splits consecutive assistant replies by senderEmployeeId and keeps streaming employee cards visible", () => {
  const messages = [
    {
      id: "u1",
      role: "user",
      content: "请大家讨论一下方案",
      createdAt: "2026-12-15T10:00:00.000Z",
      status: "complete",
    },
    {
      id: "e1",
      turnId: "group-run:1",
      role: "assistant",
      content: "我是苏禾，产品侧建议先做 3-tab 编辑器。",
      createdAt: "2026-12-15T10:00:01.000Z",
      status: "complete",
      senderEmployeeId: "suhe-pm",
      senderSnapshot: {
        employeeId: "suhe-pm",
        displayName: "苏禾",
        role: "产品总监",
        avatarTone: "indigo",
        avatarGlyph: "苏",
      },
      routeMeta: { kind: "parallel", round: 1, maxRounds: 2 },
    },
    {
      id: "e2",
      turnId: "group-run:1",
      role: "assistant",
      content: "",
      createdAt: "2026-12-15T10:00:02.000Z",
      status: "streaming",
      senderEmployeeId: "luming-arch",
      senderSnapshot: {
        employeeId: "luming-arch",
        displayName: "陆鸣",
        role: "系统架构师",
        avatarTone: "cyan",
        avatarGlyph: "陆",
      },
      routeMeta: { kind: "parallel", round: 1, maxRounds: 2 },
    },
  ];

  const { entries } = buildTranscriptEntries(messages);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].kind, "message");
  assert.equal(entries[1].kind, "assistant-turn");
  assert.equal(entries[2].kind, "assistant-turn");
  assert.equal(entries[1].parts[0].message.senderEmployeeId, "suhe-pm");
  assert.equal(entries[2].parts[0].message.senderEmployeeId, "luming-arch");
});

test("ChatSurface mounts GroupChatHeader, GroupComposerBar, and collapsible GroupInspectorDrawer", () => {
  const surface = read("../src/components/ChatSurface.tsx");
  assert.ok(surface.includes("<GroupChatHeader"));
  assert.ok(surface.includes("<GroupComposerBar"));
  assert.ok(surface.includes("<GroupInspectorDrawer"));
  assert.ok(surface.includes('activeSession?.sessionKind === "group"'));
  assert.ok(surface.includes('activeSession?.sessionKind === "employee"'));
});

test("AssistantTurn renders GroupMessageIdentityHeader and GroupMessageCitations for employee replies", () => {
  const turn = read("../src/features/chat/transcript/AssistantTurn.tsx");
  assert.ok(turn.includes("<GroupMessageIdentityHeader"));
  assert.ok(turn.includes("<GroupMessageCitations"));
  assert.ok(turn.includes("groupSenderMessage"));
});

test("Store slices route group chat sendPrompt and stop/abort cleanly through employeesApi", () => {
  const queue = read("../src/stores/slices/queue-slice.ts");
  const session = read("../src/stores/slices/session-slice.ts");
  const transcript = read("../src/stores/slices/transcript-slice.ts");
  assert.ok(queue.includes("employeesApi.sendGroupMessage"));
  assert.ok(session.includes("employeesApi.stopGroupRun"));
  assert.ok(transcript.includes("employeesApi.stopGroupRun"));
});
