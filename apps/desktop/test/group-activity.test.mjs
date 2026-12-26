import assert from "node:assert/strict";
import { register } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

register(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "helpers/ts-import-hooks.mjs")));

const {
  classifyGroupArtifactKind,
  collectGroupActivity,
  summarizeGroupToolArgs,
} = await import("../electron/main/services/group-activity.ts");
const { GroupToolQueue, GroupToolRun, safeGroupText } = await import(
  "../electron/main/services/group-tools.ts"
);

test("classifyGroupArtifactKind and summarizeGroupToolArgs redact secrets cleanly", () => {
  assert.equal(classifyGroupArtifactKind("out/frame.png"), "image");
  assert.equal(classifyGroupArtifactKind("out/final.mp4"), "video");
  assert.equal(classifyGroupArtifactKind("out/voice.mp3"), "audio");
  assert.equal(classifyGroupArtifactKind("docs/spec.md"), "file");
  assert.equal(classifyGroupArtifactKind("blob", "GenerateImages"), "image");

  const summary = summarizeGroupToolArgs(
    "Bash",
    { command: 'curl -H "Authorization: Bearer sk-secret-token-1234567890" https://example.com' },
    safeGroupText,
  );
  assert.ok(summary);
  assert.ok(!summary.includes("sk-secret-token-1234567890"), "credentials must be redacted");
});

test("only the latest approved goal restores file buttons, never drafts, stale sessions or unverified paths", async () => {
  const task = { id: "page", assigneeId: "writer", status: "done", outputs: ["index.html", "img/parrot.svg"] };
  const review = { id: "review", goalReview: true, assigneeId: "lead", kind: "review", status: "done",
    dependsOn: ["page"], outputs: [], reviewOutcome: "approved" };
  const state = { sessionId: "team", running: false, tasks: [task, review] };
  const host = { call: async () => ({ run: { state } }) };
  assert.deepEqual((await collectGroupActivity(host, "team")).approvedOutputs, task.outputs);
  assert.equal((await collectGroupActivity(host, "different")).approvedOutputs, undefined);
  for (const change of [{ running: true }, { notice: "runFailed" }, { tasks: [task] },
    { tasks: [task, { ...review, reviewOutcome: "blocked" }] }, { tasks: [{ ...task, note: "unverified" }, review] },
    { tasks: [{ ...task, outputs: ["../other", "/outside", "file:///external"] }, review] }]) {
    assert.equal((await collectGroupActivity(host, "team", undefined, { ...state, ...change })).approvedOutputs, undefined);
  }
  const invalid = { ...state, tasks: [{ ...task, note: "unverified" }, review] };
  assert.deepEqual((await collectGroupActivity(null, "team", undefined, invalid)).artifacts, []);
});

test("GroupToolRun records activity and artifacts, survives snapshot roundtrip, and merges with host ledger", async () => {
  const toolRun = new GroupToolRun(new GroupToolQueue());
  const profile = {
    id: "emp-eng",
    name: "eng",
    displayName: "工程师",
    role: "开发工程师",
    category: "engineering",
    avatarTone: "indigo",
    avatarGlyph: "工",
    description: "",
    permissionPreset: "auto",
    tools: ["inherit"],
    knowledgeSources: [],
    memoryEnabled: true,
    skills: [],
    mcpServers: [],
    enabled: true,
    source: "user",
  };

  let step = 0;
  const worker = toolRun.forEmployee({
    session: { id: "sess-a1", mode: "agent", projectPath: "/tmp/proj" },
    profile,
    round: 1,
    stage: "work",
    turnId: "group-run:a1",
    signal: new AbortController().signal,
    launch: {
      provider: { id: "starai", modelId: "m1", modelConfig: { toolCall: true } },
      providerId: "starai",
      modelId: "m1",
      thinkingLevel: "off",
      commandShell: { id: "zsh", dialect: "posix" },
    },
    deps: {
      dataDir: "/tmp",
      getHost: () => null,
      emitAgentEvent: () => {},
      emitGroupState: () => {},
      resolveEmployeeLaunch: async () => { throw new Error("unused"); },
      completeTurn: async () => ({ text: "" }),
      executeTool: async (params) => {
        if (params.toolName === "Write") {
          return { ok: true, content: { ok: true } };
        }
        return { ok: false, isError: true, errorCode: "PERMISSION_DENIED", content: { error: "denied" } };
      },
      employeeStream: async function* () {
        step += 1;
        if (step === 1) {
          yield {
            type: "done",
            message: {
              role: "assistant",
              stopReason: "toolUse",
              content: [
                { type: "toolCall", id: "tc-w", name: "Write", arguments: { path: "src/app.ts", content: "export const ok = 1;\n" } },
                { type: "toolCall", id: "tc-b", name: "Bash", arguments: { command: "rm -rf /tmp/x" } },
              ],
            },
          };
          return;
        }
        yield {
          type: "done",
          message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done." }] },
        };
      },
    },
  });

  assert.ok(worker);
  await worker.complete(
    { systemPrompt: "s", messages: [{ role: "user", content: "Write app", timestamp: 1 }], tools: worker.tools },
    "sess-a1",
    8000,
  );

  const snap = toolRun.snapshot();
  assert.equal(snap.activity?.length, 2);
  assert.equal(snap.activity?.[0]?.status, "ok");
  assert.equal(snap.activity?.[1]?.status, "denied");
  assert.equal(snap.activity?.[1]?.errorCode, "PERMISSION_DENIED");
  assert.equal(snap.artifacts?.length, 1);
  assert.equal(snap.artifacts?.[0]?.path, "src/app.ts");
  assert.equal(snap.artifacts?.[0]?.kind, "file");

  // Restore snapshot into a fresh GroupToolRun (simulating crash recovery / restart)
  const restored = new GroupToolRun(new GroupToolQueue(), snap);
  assert.equal(restored.snapshot().activity?.length, 2);
  assert.equal(restored.snapshot().artifacts?.length, 1);

  // Merge with host ledger task outputs
  const fakeHost = {
    call: async (method) => {
      assert.equal(method, "groupRuns.get");
      return {
        run: {
          updatedAt: 1000,
          state: {
            sessionId: "sess-a1",
            running: false,
            activeSpeakerIds: [],
            queuedSpeakerIds: [],
            round: 1,
            maxRounds: 4,
            tasks: [
              { id: "t1", title: "Poster", assigneeId: "emp-art", dependsOn: [], outputs: ["out/poster.png"], status: "done" },
            ],
          },
          toolState: snap,
        },
      };
    },
  };

  const merged = await collectGroupActivity(fakeHost, "sess-a1", snap);
  assert.equal(merged.artifacts.length, 2);
  assert.ok(merged.artifacts.some((a) => a.path === "src/app.ts" && a.kind === "file"));
  assert.ok(merged.artifacts.some((a) => a.path === "out/poster.png" && a.kind === "image"));
  assert.equal(merged.activity.length, 2);
});
