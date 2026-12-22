import assert from "node:assert/strict";
import { register } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
register(pathToFileURL(join(here, "helpers/ts-import-hooks.mjs")));

const { extractExplicitGroupSkillIds, resolveGroupEmployeeTools } = await import(
  "../electron/main/services/group-tool-bridge.ts"
);
const { applyGroupLearning, proposeGroupLearning } = await import(
  "../electron/main/services/group-learning.ts"
);

test("extractExplicitGroupSkillIds resolves /skill:<id> mentions and unlocks Skill tool for employee", () => {
  const catalog = [
    { id: "release-checklist", name: "release-checklist", description: "Pre-release checks" },
    { id: "sql-audit", name: "sql-audit", description: "Audit SQL" },
  ];
  const ids = extractExplicitGroupSkillIds(
    "Please follow /skill:release-checklist and double check /skill:release-checklist",
    catalog,
  );
  assert.deepEqual(ids, ["release-checklist"]);

  const resolved = resolveGroupEmployeeTools({
    profile: {
      id: "eng",
      name: "eng",
      displayName: "Engineer",
      role: "Engineering",
      category: "engineering",
      description: "Builds code",
      avatarTone: "indigo",
      avatarGlyph: "E",
      permissionPreset: "auto",
      tools: ["inherit"],
      skills: [],
      mcpServers: [],
      knowledgeSources: [],
      memoryEnabled: false,
      enabled: true,
    },
    stage: "work",
    pluginSkills: catalog,
    explicitSkillIds: ids,
  });

  assert.equal(resolved.availableSkills.length, 1);
  assert.equal(resolved.availableSkills[0].id, "release-checklist");
  assert.ok(resolved.tools.some((t) => t.name === "Skill"));
});

test("proposeGroupLearning synthesizes redacted skill and employee SOUL diffs without writing to disk", async () => {
  const calls = [];
  const host = {
    async call(method, params) {
      calls.push([method, params]);
      if (method === "session.get") {
        return {
          session: {
            id: "grp-1",
            title: "Release Room",
            sessionKind: "group",
            projectPath: "/workspace/demo",
            groupConfig: { mode: "discuss", memberIds: ["pm", "eng"], leaderId: "pm" },
            messages: [
              { id: "m1", role: "user", content: "Always verify DB migrations before tagging.", status: "complete" },
              {
                id: "m2",
                role: "assistant",
                senderEmployeeId: "eng",
                senderSnapshot: { displayName: "Engineer" },
                content: "Got it, I will run migration checks first.",
                status: "complete",
              },
            ],
          },
        };
      }
      if (method === "agents.read") {
        return {
          subagent: {
            id: params.id,
            name: params.id,
            displayName: params.id === "eng" ? "Engineer" : "PM",
            description: "Member",
            role: params.id,
            category: "engineering",
            enabled: true,
            tools: ["Read"],
            skills: [],
          },
          body: "# Original SOUL\nBe concise.",
        };
      }
      if (method === "skills.list") {
        if (params.level === "global") return { skills: [{ id: "release-gate", level: "global" }] };
        assert.equal(params.level, "project");
        assert.equal(params.projectPath, "/workspace/demo");
        return {
          skills: [
            {
              id: "release-gate",
              name: "Release Gate",
              level: "project",
              projectPath: "/workspace/demo",
              description: "Old desc",
              enabled: true,
            },
          ],
        };
      }
      if (method === "skills.read") {
        assert.equal(params.level, "project");
        return {
          skill: { id: "release-gate" },
          body: "# Release Gate\n1. Run unit tests.",
        };
      }
      throw new Error(`Unexpected write method during propose: ${method}`);
    },
  };

  const result = await proposeGroupLearning(
    {
      host,
      resolveGroupLaunch: async () => ({
        provider: { id: "p1", api: "openai-responses", modelId: "gpt-4.1-mini" },
        providerId: "p1",
        modelId: "gpt-4.1-mini",
        thinkingLevel: "off",
      }),
      completeTurn: async () => ({
        text: JSON.stringify({
          proposals: [
            {
              kind: "skill",
              action: "create",
              title: "Release Gate",
              slug: "release-gate",
              level: "project",
              description: "Verify tests and DB migrations before tagging",
              summary: "Captures the migration check rule agreed in the group.",
              afterContent: "# Release Gate\n1. Run unit tests.\n2. Verify DB migrations.\nToken: sk-123456789012345678901234567890",
              bindToEmployeeIds: ["eng", "unknown-id"],
            },
            {
              kind: "employee-instruction",
              action: "update",
              title: "Engineer SOUL",
              employeeId: "eng",
              description: "Always include migration status",
              summary: "User asked Engineer to report migration verification.",
              afterContent: "# Original SOUL\nBe concise.\nAlways verify DB migrations before release.",
            },
          ],
        }),
      }),
    },
    { sessionId: "grp-1" },
  );

  assert.equal(result.proposals.length, 2);
  const [skillProp, soulProp] = result.proposals;
  // Existing skill should automatically flip to "update" and hydrate beforeContent.
  assert.equal(skillProp.kind, "skill");
  assert.equal(skillProp.action, "update");
  assert.equal(skillProp.beforeContent, "# Release Gate\n1. Run unit tests.");
  assert.equal(skillProp.afterContent.includes("sk-1234567890"), false, "secrets must be redacted");
  assert.deepEqual(skillProp.bindToEmployeeIds, ["eng"]);

  assert.equal(soulProp.kind, "employee-instruction");
  assert.equal(soulProp.employeeId, "eng");
  assert.equal(soulProp.beforeContent, "# Original SOUL\nBe concise.");
  assert.equal(calls.some(([m]) => m === "skills.create" || m === "skills.update" || m === "agents.update"), false);
});

test("applyGroupLearning persists approved skill + employee bindings and employee SOUL updates", async () => {
  const calls = [];
  const emitted = [];
  const host = {
    async call(method, params) {
      calls.push([method, params]);
      if (method === "session.get") {
        return { session: { id: "grp-1", projectPath: "/workspace/demo", sessionKind: "group", groupConfig: { memberIds: ["eng"] } } };
      }
      if (method === "skills.read") {
        return { skill: null, body: null };
      }
      if (method === "skills.create") {
        return { skill: { id: params.skill.id } };
      }
      if (method === "agents.read") {
        return { subagent: { id: params.id, skills: ["existing-skill"] }, body: "old" };
      }
      if (method === "agents.update") {
        return { subagent: { id: params.id } };
      }
      return { ok: true };
    },
  };

  const skillRes = await applyGroupLearning(
    { host, sendToRenderer: (ch, payload) => emitted.push([ch, payload]) },
    {
      sessionId: "grp-1",
      proposal: {
        id: "p1",
        kind: "skill",
        action: "create",
        title: "Migration Audit",
        slug: "migration-audit",
        level: "project",
        sourceProjectPath: "/workspace/demo",
        description: "Verify DB migrations",
        summary: "From release discussion",
        beforeContent: "",
        afterContent: "# Migration Audit\nCheck schema version.",
        bindToEmployeeIds: ["eng"],
      },
    },
  );

  assert.equal(skillRes.ok, true);
  assert.equal(skillRes.targetId, "migration-audit");
  assert.deepEqual(skillRes.boundEmployeeIds, ["eng"]);
  assert.ok(calls.some(([m, p]) => m === "skills.create" && p.skill.id === "migration-audit" && p.skill.level === "project"));
  assert.ok(calls.some(([m, p]) => m === "agents.update" && p.id === "eng" && p.subagent.skills.includes("migration-audit")));
  assert.ok(emitted.some(([, p]) => p?.reason === "skill"));
  assert.ok(emitted.some(([, p]) => p?.reason === "subagent"));

  const soulRes = await applyGroupLearning(
    { host, sendToRenderer: (ch, payload) => emitted.push([ch, payload]) },
    {
      sessionId: "grp-1",
      proposal: {
        id: "p2",
        kind: "employee-instruction",
        action: "update",
        title: "Engineer",
        employeeId: "eng",
        description: "Updated SOUL",
        summary: "Keep migration notes",
        beforeContent: "old",
        afterContent: "# Engineer\nAlways list migration status.",
      },
    },
  );

  assert.equal(soulRes.ok, true);
  assert.equal(soulRes.targetId, "eng");
  assert.ok(calls.some(([m, p]) => m === "agents.update" && p.id === "eng" && p.subagent.body?.includes("Always list migration status.")));
});

test("approved changes are scoped, compare the displayed body and preserve activation", async () => {
  const writes = [];
  let body = "reviewed";
  const host = { async call(method, params) {
    if (method === "session.get") return { session: { id: "g", projectPath: "/demo", sessionKind: "group", groupConfig: { memberIds: ["eng"] } } };
    if (method === "skills.read") return { skill: body === null ? null : { id: "check", enabled: false }, body };
    if (method === "agents.read") return { subagent: { id: "eng" }, body };
    writes.push([method, params]);
    return { skill: { id: "check" }, subagent: { id: "eng" } };
  } };
  const apply = (patch) => applyGroupLearning({ host }, { sessionId: "g", proposal: {
    kind: "skill", action: "update", title: "Check", slug: "check", level: "project", sourceProjectPath: "/demo",
    beforeContent: "reviewed", afterContent: "replacement", ...patch,
  } });
  await assert.rejects(apply({ action: "create", beforeContent: "" }));
  await assert.rejects(apply({ sourceProjectPath: "/moved" }));
  body = "newer edit";
  await assert.rejects(apply({}));
  await assert.rejects(apply({ kind: "employee-instruction", employeeId: "eng" }));
  body = null;
  await assert.rejects(apply({}));
  assert.deepEqual(writes, []);
  body = "reviewed";
  await apply({});
  assert.equal(writes[0][0], "skills.update");
  assert.equal(writes[0][1].skill.expectedBody, "reviewed");
  assert.equal(writes[0][1].skill.enabled, undefined);
});
