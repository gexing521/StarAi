import assert from "node:assert/strict";
import { register } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

register(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "helpers/ts-import-hooks.mjs")));

const { createSessionCoordination } = await import("../electron/main/runtime/session-coordination.ts");
const {
  employeeAllowsMcpServer,
  isGroupToolReadOnly,
  resolveGroupEmployeeTools,
  selectEmployeeSkills,
} = await import("../electron/main/services/group-tool-bridge.ts");
const { GroupToolQueue, GroupToolRun } = await import("../electron/main/services/group-tools.ts");

function makeProfile(overrides = {}) {
  return {
    id: "emp-eng",
    name: "emp-eng",
    displayName: "工程师",
    role: "全栈开发工程师",
    category: "engineering",
    avatarTone: "indigo",
    avatarGlyph: "工",
    description: "Software engineer",
    permissionPreset: "auto",
    tools: ["inherit"],
    knowledgeSources: [],
    memoryEnabled: true,
    skills: [],
    mcpServers: [],
    enabled: true,
    source: "user",
    ...overrides,
  };
}

test("group-tool-bridge unlocks web search, browser, bound MCP, Computer Use, and Skill by scope", () => {
  const pluginTools = [
    { name: "plugin_starai_search_web_search", description: "Search web", risk: "low" },
    {
      name: "plugin_pi_browser_Browser",
      description: "Browser automation",
      risk: "medium",
      planSafeActions: ["navigate", "snapshot", "screenshot", "console"],
    },
    { name: "mcp_github_create_issue", mcpServerId: "github", description: "Create GitHub issue" },
    { name: "mcp_slack_post_message", mcpServerId: "slack", description: "Post to Slack" },
  ];
  const pluginSkills = [
    { id: "code-review", name: "Code Review", description: "Structured review checklist" },
    { id: "unused-skill", name: "Unused", description: "Not bound" },
  ];

  const profile = makeProfile({
    skills: ["code-review"],
    mcpServers: ["github"],
  });

  const resolved = resolveGroupEmployeeTools({
    profile,
    stage: "work",
    commandShell: { id: "zsh", dialect: "posix" },
    pluginTools,
    pluginSkills,
    computerUseEnabled: true,
  });

  const names = resolved.tools.map((t) => t.name);
  assert.ok(names.includes("plugin_starai_search_web_search"), "web search should be enabled");
  assert.ok(names.includes("plugin_pi_browser_Browser"), "browser tool should be enabled");
  assert.ok(names.includes("mcp_github_create_issue"), "bound MCP tool should be enabled");
  assert.ok(!names.includes("mcp_slack_post_message"), "unbound MCP server must stay hidden");
  assert.ok(names.includes("Computer"), "Computer Use should be enabled when auto + shell + enabled");
  assert.ok(names.includes("Skill"), "Skill tool should be enabled when employee has bound skills");
  assert.deepEqual(resolved.availableSkills.map((s) => s.id), ["code-review"]);

  assert.equal(isGroupToolReadOnly("Skill"), true);
  assert.equal(isGroupToolReadOnly("plugin_starai_search_web_search"), true);
  assert.equal(isGroupToolReadOnly("Computer", { observeOnly: true }), true);
  assert.equal(isGroupToolReadOnly("Computer", { instruction: "click save" }), false);
  assert.equal(
    isGroupToolReadOnly("plugin_pi_browser_Browser", { action: "snapshot" }, pluginTools[1]),
    true,
  );
  assert.equal(
    isGroupToolReadOnly("plugin_pi_browser_Browser", { action: "click" }, pluginTools[1]),
    false,
  );
  assert.equal(employeeAllowsMcpServer(profile, "github"), true);
  assert.equal(employeeAllowsMcpServer(profile, "slack"), false);
  assert.deepEqual(
    selectEmployeeSkills(makeProfile({ skills: [] }), pluginSkills, ["unused-skill"]).map((s) => s.id),
    ["unused-skill"],
  );
});

test("group-tool-bridge respects readonly review stage and Computer Use disabled setting", () => {
  const pluginTools = [
    { name: "plugin_starai_search_web_search", description: "Search web", risk: "low" },
    { name: "mcp_github_create_issue", mcpServerId: "github", description: "Create issue" },
  ];
  const profile = makeProfile({ mcpServers: ["github"] });

  const reviewResolved = resolveGroupEmployeeTools({
    profile,
    stage: "review",
    pluginTools,
    computerUseEnabled: true,
  });
  const reviewNames = reviewResolved.tools.map((t) => t.name);
  assert.ok(reviewNames.includes("plugin_starai_search_web_search"), "web search allowed in review");
  assert.ok(!reviewNames.includes("mcp_github_create_issue"), "mutating MCP blocked in review");
  assert.ok(!reviewNames.includes("Computer"), "Computer Use blocked in review");

  const noCuResolved = resolveGroupEmployeeTools({
    profile,
    stage: "work",
    pluginTools,
    computerUseEnabled: false,
  });
  assert.ok(!noCuResolved.tools.some((t) => t.name === "Computer"));
});

test("a code worker with Write but no shell receives accurate file instructions", () => {
  const run = new GroupToolRun(new GroupToolQueue());
  const worker = role => run.forEmployee({
    profile: makeProfile({ role, permissionPreset: "edit", tools: ["Read", "Write"] }),
    session: { id: "temporary", mode: "agent" }, round: 1, turnId: "first", stage: "work",
    signal: new AbortController().signal, launch: { provider: {} }, deps: { executeTool: () => assert.fail() },
  });
  const engineer = worker("Software Engineer");
  assert.ok(engineer.tools.some(t => t.name === "Write"));
  assert.ok(!engineer.tools.some(t => t.name === "Bash"));
  assert.doesNotMatch(engineer.toolContext, /documents only|not code/i);
  assert.match(engineer.toolContext, /session scratch/);
  assert.match(worker("Illustrator").toolContext, /documents only/i);
});

test("sessionCoordination.registerGroupToolTurn bridges isTurnDispatchable and activeTurnModel cleanly", () => {
  const coordination = createSessionCoordination({
    activeTurns: new Map(),
    getMainWindow: () => null,
    getViewingSessionId: () => null,
  });

  assert.equal(coordination.isTurnDispatchable("sess-1", "group-run:abc"), false);
  assert.equal(coordination.activeTurnModel("sess-1"), undefined);

  const release = coordination.registerGroupToolTurn("sess-1", "group-run:abc", {
    providerId: "starai",
    modelId: "gemini-4-neon",
  });

  assert.equal(coordination.isTurnDispatchable("sess-1", "group-run:abc"), true);
  assert.equal(coordination.isTurnDispatchable("sess-1", "group-run:other"), false);
  assert.deepEqual(coordination.activeTurnModel("sess-1"), {
    providerId: "starai",
    modelId: "gemini-4-neon",
  });
  assert.equal(coordination.isSessionBusy("sess-1"), false, "direct-session busy flag remains unaffected");

  release();
  assert.equal(coordination.isTurnDispatchable("sess-1", "group-run:abc"), false);
  assert.equal(coordination.activeTurnModel("sess-1"), undefined);
});

test("GroupToolRun forwards declaredRisk, planSafeActions, and leases registerGroupToolTurn around execution", async () => {
  const events = [];
  const calls = [];
  let leasedDuringExecution = false;
  let releasedAfterExecution = false;

  const toolRun = new GroupToolRun(new GroupToolQueue());
  const profile = makeProfile({ mcpServers: ["github"] });
  const worker = toolRun.forEmployee({
    session: { id: "sess-g1", mode: "agent", projectPath: "/tmp/proj" },
    profile,
    round: 1,
    stage: "work",
    turnId: "group-run:1",
    signal: new AbortController().signal,
    launch: {
      provider: { id: "starai", modelId: "gemini-4-neon", modelConfig: { toolCall: true } },
      providerId: "starai",
      modelId: "gemini-4-neon",
      thinkingLevel: "off",
      pluginTools: [
        {
          name: "plugin_pi_browser_Browser",
          description: "Browser",
          parameters: {
            type: "object",
            properties: {
              action: { type: "string" },
            },
          },
          risk: "medium",
          planSafeActions: ["snapshot"],
        },
      ],
    },
    deps: {
      dataDir: "/tmp",
      getHost: () => null,
      emitAgentEvent: (env) => events.push(env),
      emitGroupState: () => {},
      resolveEmployeeLaunch: async () => { throw new Error("unused"); },
      completeTurn: async () => ({ text: "" }),
      registerGroupToolTurn: (_sid, _tid, model) => {
        leasedDuringExecution = Boolean(model.providerId && model.modelId);
        return () => {
          leasedDuringExecution = false;
          releasedAfterExecution = true;
        };
      },
      executeTool: async (params) => {
        calls.push({ ...params, leased: leasedDuringExecution });
        return { ok: true, content: { title: "Example" } };
      },
      employeeStream: async function* (_provider, context) {
        const hasToolResult = context.messages.some((m) => m.role === "toolResult");
        if (!hasToolResult) {
          yield {
            type: "done",
            message: {
              role: "assistant",
              stopReason: "toolUse",
              content: [
                {
                  type: "toolCall",
                  id: "tc-browser-1",
                  name: "plugin_pi_browser_Browser",
                  arguments: { action: "snapshot" },
                },
              ],
            },
          };
          return;
        }
        yield {
          type: "done",
          message: {
            role: "assistant",
            stopReason: "stop",
            content: [{ type: "text", text: "Snapshot inspected." }],
          },
        };
      },
    },
  });

  assert.ok(worker);
  const res = await worker.complete(
    { systemPrompt: "sys", messages: [{ role: "user", content: "Inspect page", timestamp: 1 }], tools: worker.tools },
    "sess-g1",
    8000,
  );
  assert.equal(res.text, "Snapshot inspected.");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].toolName, "plugin_pi_browser_Browser");
  assert.equal(calls[0].declaredRisk, "medium");
  assert.deepEqual(calls[0].planSafeActions, ["snapshot"]);
  assert.equal(calls[0].leased, true);
  assert.equal(releasedAfterExecution, true);
  assert.equal(worker.canRetry(), true, "read-only browser snapshot keeps turn retryable");
  assert.ok(events.some((e) => e.event.type === "tool_start" && e.event.toolName === "plugin_pi_browser_Browser"));
});
