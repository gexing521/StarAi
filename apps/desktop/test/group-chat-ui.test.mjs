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

test("AssistantTurn renders GroupMessageIdentityHeader and GroupMessageCitations for employee replies", () => {
  const turn = read("../src/features/chat/transcript/AssistantTurn.tsx");
  assert.ok(turn.includes("<GroupMessageIdentityHeader"));
  assert.ok(turn.includes("<GroupMessageCitations"));
  assert.ok(turn.includes("groupSenderMessage"));
});

test("group questions hide only the routing prefix in the bubble and copy, preserving the original handoff", async () => {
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
    assert.match(raw.parts[0].message.content, /@/);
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
  Object.assign(useAppStore.getInitialState(), {
    activeSessionId: "direct",
    sessions: [
      { id: "direct" },
      { id: "group", groupConfig: { memberIds: ["director", "editor"] } },
      { id: "namesake", groupConfig: { memberIds: ["director", "用户"] } },
    ],
  });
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
    senderSnapshot: { employeeId: id, displayName: id, avatarGlyph: "A", avatarTone: "cyan", role: "Reviewer" },
    content: "", thinking: `Summary for ${id}`, createdAt: "2026-12-17T00:00:00Z",
  }));
  const parallel = renderToStaticMarkup(createElement(I18nextProvider, { i18n },
    createElement(SlotSessionProvider, { sessionId: "group" },
      createElement(TranscriptHistory, { entries: buildTranscriptEntries(speakers).entries, isRunning: true }))));
  assert.equal(parallel.match(/data-testid="group-message-identity"/g)?.length, 2);
  assert.equal(parallel.match(/emp-avatar--sm/g)?.length, 2);
  assert.equal(parallel.match(/>Reviewer</g)?.length, 2);
  assert.equal(parallel.match(/class="turn-process open active"/g)?.length, 2);
  assert.doesNotMatch(parallel, /group-msg-thinking|group-msg-followup/);

  const { SessionIdentityBadge } = await vite.ssrLoadModule("/src/components/employees/EmployeeAvatar.tsx");
  const badge = (session) => renderToStaticMarkup(createElement(SessionIdentityBadge, { session }));
  const group = (avatarImage) => badge({
    sessionKind: "group", title: "design", groupConfig: { memberIds: ["editor"], avatarImage },
  });
  assert.match(group("team.png"), /src="pi-media:\/\/employee-avatar\/team\.png"/);
  assert.match(group("../invalid.png"), /aria-hidden="true">D</);
  const employee = badge({ sessionKind: "employee", title: "Editor", employeeId: "luzhou-editor" });
  assert.match(employee, /emp-avatar--xs/);
  assert.match(employee, /src="pi-media:\/\/employee-avatar\/starai-v1-luzhou-editor\.webp"/);
  assert.equal(badge({ title: "Ordinary chat" }), "");

  const { ChatSurface } = await vite.ssrLoadModule("/src/components/ChatSurface.tsx");
  for (const sessionKind of ["group", "employee"]) {
    Object.assign(useAppStore.getInitialState(), {
      activeSessionId: "archive", retainedSessionIds: [], messages: [],
      sessions: [{ id: "archive", title: "Old chat", sessionKind }],
    });
    const surface = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(ChatSurface)));
    assert.match(surface, /archived-conversation/);
    assert.doesNotMatch(surface, /home-empty|composer-input|group-chat-header/);
  }
});
