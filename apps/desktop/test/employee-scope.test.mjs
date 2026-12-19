import assert from "node:assert/strict";
import test from "node:test";
import { EMPLOYEE_STARTER_PRESETS } from "@pi-desktop/shared";
import { employeeScope, employeeScopePrompt, groupStage, jobAllowsTool } from "../electron/main/services/employee-scope.ts";
import { parseTaskPlan } from "../electron/main/services/group-task-board.ts";
import { planCoordination } from "../electron/main/services/group-coordination.ts";
import { buildEmployeeSystemContext } from "../electron/main/services/employee-prompt-helper.ts";
import { planGroupRound } from "../electron/main/services/group-router.ts";

const director = { id: "a", displayName: "First", role: "短剧导演" };
const engineer = { id: "b", displayName: "Second", role: "软件工程师" };
const writer = { id: "c", displayName: "Third", role: "编剧" };
const roster = [director, engineer, writer];
const block = task => `Brief\n\n\`\`\`group-tasks\n${JSON.stringify([task])}\n\`\`\``;

test("all starter job titles resolve consistently across languages, independent of employee identity", async () => {
  for (const employee of EMPLOYEE_STARTER_PRESETS) {
    const scope = employeeScope(employee);
    assert.notEqual(scope.kind, "custom", employee.role);
    assert.equal(employeeScope({ role: employee.roleEn }).kind, scope.kind, employee.roleEn);
    assert.equal(employeeScopePrompt({ ...employee, id: "new", displayName: "Renamed" }), employeeScopePrompt(employee));
    const direct = await buildEmployeeSystemContext({ employee, body: "" });
    assert.ok(direct.systemPrompt.includes(scope.owns));
  }
  assert.match(employeeScopePrompt(engineer), /Do not author screenplays/);
  assert.match(employeeScopePrompt(writer), /Do not write or run code/);
  assert.equal(jobAllowsTool({ ...engineer, role: "Director" }, "work", "Bash"), false);
  assert.equal(jobAllowsTool({ ...director, role: "Developer" }, "work", "Bash"), true);
  assert.equal(jobAllowsTool({ role: "Unknown" }, "work", "Write"), false);
  assert.equal(jobAllowsTool(writer, "work", "Write", { path: "scene.md" }), true);
  assert.equal(jobAllowsTool(writer, "work", "Edit", { path: "scene.py" }), false);
  assert.equal(groupStage({ kind: "handoff", round: 1, maxRounds: 3 }), "brief");
  assert.equal(groupStage({ kind: "handoff", round: 1, maxRounds: 3, brief: false }), "work");
  assert.equal(groupStage({ kind: "debate", round: 2 }), "review");
});

test("the board rejects self-assignment and mismatched deliverables, not legitimate review", () => {
  for (const [person, title, outputs, ok] of [
    [director, "编写代码", [], false], [writer, "Build", ["build.py"], false],
    [engineer, "写一份短剧剧本", [], false], [engineer, "Write dialogue", [], false],
    [writer, "写对白", ["story.fountain"], true], [engineer, "实现代码", ["main.py"], true],
    [director, "审核剧本", [], true],
    [engineer, "写一个剧本编辑器", ["editor.ts"], true],
  ]) assert.equal(!!parseTaskPlan(block({ title, assignee: person.id, outputs }), roster), ok, title);
  const plan = planCoordination({ members: roster, userText: "@First coordinate the team", config: { mode: "handoff" } });
  plan.rounds[0].replyText(block({ title: "Review", assignee: director.id }), true);
  assert.ok(!plan.board);
});

test("smart routing prefers the matching specialist without overriding an explicit mention", async () => {
  const choose = async userText => (await planGroupRound({ config: { mode: "discuss" }, members: roster, userText,
    round: 1, maxRounds: 3, mentionedEmployeeIds: [], alreadySpokenIds: [] })).speakers.map(m => m.id);
  assert.deepEqual(await choose("写一个剧本"), [writer.id]);
  assert.deepEqual(await choose("编写 Python 代码"), [engineer.id]);
  assert.deepEqual(await choose("@First 写一个剧本"), [director.id]);
});
