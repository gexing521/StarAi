import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));
const { buildTranscriptEntries } = await import("../src/lib/assistant-turns.ts");

test("an employee keeps its identity while a summary streams, with only the answer in Copy", async () => {
  const { groupTurnSender } = await import("../src/lib/group-turn-display.ts");
  const { getAssistantTurnContent } = await import("../src/lib/transcript-summary.ts");
  const row = { id: "m", role: "assistant", senderEmployeeId: "member-a", senderSnapshot: { displayName: "Ada" },
    content: "", thinking: "Checking the files.", status: "streaming", createdAt: "2026-12-18T17:00:00Z" };
  const live = buildTranscriptEntries([row]).entries[0];
  assert.equal(groupTurnSender(live.parts)?.senderSnapshot.displayName, "Ada");
  assert.equal(live.parts[0].items[0].kind, "thinking");
  const final = buildTranscriptEntries([{ ...row, status: "complete", content: "Done" }]).entries[0];
  assert.equal(groupTurnSender(final.parts)?.content, "Done");
  assert.equal(getAssistantTurnContent(final), "Done");
});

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

test("group questions hide only the routing prefix in the bubble and copy, preserving the original handoff", async () => {
  const { asksGroupUser } = await import("@pi-desktop/shared");
  const { getAssistantTurnContent } = await import("../src/lib/transcript-summary.ts");
  const { visibleGroupTurn } = await import("../src/lib/group-turn-display.ts");
  const turn = (content, status = "complete", senderEmployeeId = "director") => buildTranscriptEntries([{
    id: "e1", role: "assistant", content, status, senderEmployeeId, createdAt: "2026-12-17T00:00:00Z",
  }]).entries[0];
  for (const [prefix, status] of [["@用户 ", "complete"], ["@用戶：", "streaming"], ["@User, ", "complete"]]) {
    const raw = turn(`已更新。\n\n${prefix}四首里你想先定哪一首？`, status);
    const shown = visibleGroupTurn(raw, []);
    assert.equal(shown.parts[0].message.content, "已更新。\n\n四首里你想先定哪一首？");
    assert.equal(getAssistantTurnContent(shown), "已更新。\n\n四首里你想先定哪一首？");
    assert.ok(asksGroupUser(raw.parts[0].message.content));
  }
  const options = "**选哪一首？**\n\n- 第一首\n- 第二首";
  const listed = turn(`说明。\n\n**@用户**：${options}`);
  assert.equal(getAssistantTurnContent(visibleGroupTurn(listed, [])), `说明。\n\n${options}`);
  assert.equal(getAssistantTurnContent(visibleGroupTurn(turn(options), [])), options);
  for (const original of [turn("@用户名 你好"), turn("请 @用户 确认"), turn("@用户 示例\n后文"),
    turn("> @用户 示例"), turn("    @用户 示例"), turn("```text\n@用户 示例", "streaming"),
    turn("@洛音 接手"), turn("```\n@用户 示例\n```"), turn("@用户 示例", "complete", null)]) {
    assert.equal(visibleGroupTurn(original, []), original);
  }
  const named = turn("@用户 接手");
  assert.equal(visibleGroupTurn(named, [{ id: "member", displayName: "用户" }]), named);
  assert.equal(visibleGroupTurn(turn("问题：\n@用", "streaming"), []).parts[0].message.content, "问题：\n");
});

test("group history renders the question without its internal handle", async (t) => {
  const { createServer } = await import("vite");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createInstance } = await import("i18next");
  const { I18nextProvider } = await import("react-i18next");
  const vite = await createServer({
    root: join(here, ".."), configFile: false, appType: "custom",
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => vite.close());
  const { TranscriptHistory } = await vite.ssrLoadModule("/src/features/chat/transcript/AssistantTurn.tsx");
  const { SlotSessionProvider } = await vite.ssrLoadModule("/src/plugins/renderer-slots/use-slots.tsx");
  const { useAppStore } = await vite.ssrLoadModule("/src/stores/app-store.ts");
  const { useEmployeesStore } = await vite.ssrLoadModule("/src/stores/employees-store.ts");
  Object.assign(useAppStore.getInitialState(), {
    activeSessionId: "direct",
    sessions: [
      { id: "direct" },
      { id: "group", groupConfig: { memberIds: ["director", "editor"] } },
      { id: "namesake", groupConfig: { memberIds: ["director", "other"] } },
    ],
  });
  useEmployeesStore.getInitialState().employees = [{ id: "other", displayName: "用户" }];
  const i18n = createInstance();
  await i18n.init({ lng: "en", resources: {} });
  const { entries } = buildTranscriptEntries([{
    id: "reply", role: "assistant", senderEmployeeId: "director", status: "complete",
    content: "已更新。\n\n@用户 四首里你想先定哪一首？", createdAt: "2026-12-17T00:00:00Z",
  }]);
  const render = (sessionId) => renderToStaticMarkup(createElement(I18nextProvider, { i18n },
    createElement(SlotSessionProvider, { sessionId },
      createElement(TranscriptHistory, { entries, isRunning: false }))));
  const html = render("group");
  assert.match(html, /四首里你想先定哪一首？/);
  assert.doesNotMatch(html, /@用户/);
  assert.match(render("direct"), /@用户/);
  assert.match(render("namesake"), /@用户/);

  const speakers = ["director", "editor"].map(id => ({
    id, role: "assistant", senderEmployeeId: id, status: "streaming", turnId: "group-run:1",
    senderSnapshot: { employeeId: id, displayName: id, avatarGlyph: "A", avatarTone: "cyan" },
    content: "", thinking: `Summary for ${id}`, createdAt: "2026-12-17T00:00:00Z",
  }));
  const parallel = renderToStaticMarkup(createElement(I18nextProvider, { i18n },
    createElement(SlotSessionProvider, { sessionId: "group" },
      createElement(TranscriptHistory, { entries: buildTranscriptEntries(speakers).entries, isRunning: true }))));
  assert.equal(parallel.match(/data-testid="group-message-identity"/g)?.length, 2);
  assert.equal(parallel.match(/class="turn-process open active"/g)?.length, 2);
  assert.doesNotMatch(parallel, /group-msg-thinking/);
});

test("a review pause names its reason in every locale and keeps the generic notice otherwise", async (t) => {
  const { createServer } = await import("vite");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createInstance } = await import("i18next");
  const { I18nextProvider } = await import("react-i18next");
  const { flattenCatalog } = await import("../../../packages/i18n/src/locale-info.ts");
  const issues = ["plan", "delivery", "unavailable", "decision"];
  const catalogs = {};
  for (const id of ["en", "zh-CN", "zh-TW", "de", "es", "fr", "ko", "pt-BR", "tr"]) {
    const catalog = (await import(`../../../packages/i18n/src/locales/${id}/index.ts`)).default;
    const participation = catalog.groupChat.participation;
    assert.deepEqual(Object.keys(participation.reviewIssues).sort(), [...issues].sort(), id);
    for (const issue of issues) assert.ok(participation.reviewIssues[issue]?.trim(), `${id} ${issue}`);
    // The generic notice stays a string so the existing fallback keeps working.
    assert.equal(typeof participation.notices.reviewPending, "string", id);
    catalogs[id] = catalog;
  }

  const vite = await createServer({
    root: join(here, ".."), configFile: false, appType: "custom",
    server: { middlewareMode: true, hmr: false, ws: false },
    esbuild: { jsx: "automatic" }, optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => vite.close());
  const { GroupComposerBar } = await vite.ssrLoadModule("/src/features/chat/group/GroupComposerBar.tsx");
  const { useEmployeesStore } = await vite.ssrLoadModule("/src/stores/employees-store.ts");
  // Server rendering reads the store's initial state, so the fixture mutates that object.
  const store = useEmployeesStore.getInitialState();
  store.employees = [{ id: "lead", displayName: "Lead" }, { id: "writer", displayName: "Writer" }];
  const session = { id: "group", sessionKind: "group", groupConfig: { memberIds: ["lead", "writer"], mode: "handoff", continuousHandoff: false } };
  const paused = (state) => ({
    sessionId: "group", running: false, activeSpeakerIds: [], queuedSpeakerIds: [], round: 1, maxRounds: 4, resumable: true, ...state,
  });
  const instance = async (lng) => {
    const i18n = createInstance();
    await i18n.init({ lng, resources: { [lng]: { translation: flattenCatalog(catalogs[lng]) } } });
    return i18n;
  };
  const en = await instance("en");
  const zh = await instance("zh-CN");
  const render = (runState, i18n = en) => {
    store.groupRunStates = { group: runState };
    return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(GroupComposerBar, { session })));
  };
  for (const [locale, catalog] of Object.entries(catalogs)) {
    const language = await instance(locale);
    for (const reviewOutcome of ["approved", "changes_requested", "blocked"]) {
      const approved = reviewOutcome === "approved";
      const tasks = [{ id: "final_review", goalReview: true, kind: "review", assigneeId: "lead", title: "Internal title",
        outputs: [], dependsOn: [], status: approved ? "done" : "blocked", note: approved ? undefined : "failed", reviewOutcome }];
      const markup = render(paused({ tasks, resumable: false }), language);
      assert.ok(markup.includes(catalog.groupChat.goal.reviewTitle), locale);
      assert.ok(markup.includes(catalog.groupChat.goal.verdict[reviewOutcome]), locale);
      assert.ok(!markup.includes("Internal title") && !markup.includes(catalog.groupChat.taskBoard.notes.failed));
      const file = { id: "page", kind: "work", title: "Page", assigneeId: "writer", dependsOn: [], outputs: ["index.html"], status: "done" };
      const delivery = paused({ tasks: [file, { ...tasks[0], dependsOn: ["page"] }], resumable: false });
      const finished = render(delivery, language);
      assert.equal(finished.includes('data-testid="group-delivery"'), approved, locale);
      if (approved) {
        assert.ok(finished.includes(catalog.chat.downloadFile) && finished.includes(catalog.chat.previewFile), locale);
        assert.ok(finished.includes(catalog.groupChat.goal.temporaryFiles), locale);
        for (const overrides of [{ running: true }, { resumable: true }, { notice: "runFailed" },
          { tasks: [{ ...file, note: "unverified" }, delivery.tasks[1]] }]) {
          assert.ok(!render({ ...delivery, ...overrides }, language).includes('data-testid="group-delivery"'));
        }
      }
    }
  }
  const enText = catalogs.en.groupChat.participation;
  for (const issue of issues) {
    const html = render(paused({ notice: "reviewPending", reviewIssue: issue }));
    assert.ok(html.includes(enText.reviewIssues[issue]), issue);
    assert.ok(!html.includes(enText.notices.reviewPending), issue);
    assert.ok(html.includes('data-testid="group-continue"'), issue);
  }
  for (const state of [{ notice: "reviewPending" }, { notice: "reviewPending", reviewIssue: "future" }]) {
    assert.ok(render(paused(state)).includes(enText.notices.reviewPending));
  }
  // Another notice is never replaced by a review reason.
  const stalled = render(paused({ notice: "handoffStalled", reviewIssue: "plan" }));
  assert.ok(stalled.includes(enText.notices.handoffStalled));
  assert.ok(!stalled.includes(enText.reviewIssues.plan));
  const zhText = catalogs["zh-CN"].groupChat.participation;
  const waiting = paused({ notice: "awaitingUser", awaitingSpeakerIds: ["lead"], resumable: false });
  const html = render({ ...waiting, pendingAsk: {
    employeeId: "lead", employeeName: "Lead", question: "Continue?", options: ["Yes", "No"],
  } }, zh);
  assert.match(html, /data-testid="group-ask-card"/);
  assert.match(html, /Continue\?/);
  assert.doesNotMatch(html, /role="status"/);
  assert.match(render(waiting, zh), /role="status"/);
  assert.ok(render(paused({ notice: "reviewPending", reviewIssue: "unavailable" }), zh).includes(zhText.reviewIssues.unavailable));
});
