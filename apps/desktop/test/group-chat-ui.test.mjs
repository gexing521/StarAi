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
  const composer = read("../src/components/Composer.tsx");
  assert.ok(!surface.includes("<GroupComposerBar"));
  assert.match(composer, /className="composer-stack"[\s\S]*<GroupComposerBar[\s\S]*ref=\{composerShellRef\}/);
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

test("Store slices route group chat sendPrompt, regenerate, retry, and stop cleanly through employeesApi", () => {
  const queue = read("../src/stores/slices/queue-slice.ts");
  const session = read("../src/stores/slices/session-slice.ts");
  const transcript = read("../src/stores/slices/transcript-slice.ts");
  const register = read("../electron/main/ipc/register.ts");
  const employeesStore = read("../src/stores/employees-store.ts");
  assert.ok(queue.includes("employeesApi.sendGroupMessage"));
  assert.ok(session.includes("employeesApi.stopGroupRun"));
  assert.ok(transcript.includes("employeesApi.stopGroupRun"));
  // Regenerate (editUserMessage / retryAssistantMessage) and retryLastPrompt route group sessions via sendGroupMessage + truncateFromMessageId
  assert.ok(transcript.includes("employeesApi.sendGroupMessage"));
  assert.ok(transcript.includes("truncateFromMessageId"));
  // GroupOrchestrator forwards agent_end directly to renderer (never dropped by sidecar activeTurns filter)
  assert.match(register, /emitAgentEvent: \(envelope\) => \{[\s\S]*?activeToolCalls\.set[\s\S]*?activeToolCalls\.delete[\s\S]*?sendToRenderer\(IPC\.event\.agentMessage, envelope\)/);
  assert.ok(register.includes("sidecar.executeGroupTool(params, signal)"));
  // Group state running=false clears app-store running state as belt-and-suspenders defense
  assert.ok(employeesStore.includes("if (!runState.running)"));
});

test("@ autocomplete renders employee avatar, displayName, and role in group and direct chats", () => {
  const hook = read("../src/hooks/use-composer-autocomplete.ts");
  const menu = read("../src/components/ComposerAutocomplete.tsx");
  assert.ok(hook.includes("filterGroupEmployees"));
  assert.ok(hook.includes('kind: "employee"'));
  assert.ok(hook.includes("employeesBySlug"));
  assert.ok(hook.includes("groupMentionHandle(item.employee, groupMembers)"));
  assert.ok(hook.includes("applyCompletion(value, trigger, `@${handle} `)"));
  assert.ok(menu.includes("EmployeeAvatar"));
  assert.ok(menu.includes("composer-ac-employee-name"));
  assert.ok(menu.includes("composer-ac-role"));
  assert.ok(menu.includes("groupChat.composer.mentionGroupMembers"));
});

test("GroupChatHeader and GroupInspectorDrawer support adding and removing members dynamically", () => {
  const header = read("../src/features/chat/group/GroupChatHeader.tsx");
  const inspector = read("../src/features/chat/group/GroupInspectorDrawer.tsx");
  const store = read("../src/stores/employees-store.ts");
  assert.ok(header.includes("MIN_ACTIVE_GROUP_MEMBERS"));
  assert.ok(header.includes('data-testid="group-add-member-btn"'));
  assert.ok(header.includes("handleAddMember"));
  assert.ok(header.includes("handleRemoveMember"));
  assert.ok(header.includes("group-member-pill-remove"));
  assert.ok(inspector.includes("MIN_ACTIVE_GROUP_MEMBERS"));
  assert.ok(inspector.includes("group-inspector-adder"));
  assert.ok(inspector.includes("ensureLoaded"));
  assert.ok(store.includes("groupConfig: normalized"));
});
