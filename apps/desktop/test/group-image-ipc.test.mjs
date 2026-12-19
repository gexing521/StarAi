import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { IPC } from "@pi-desktop/shared";

// Load the real IPC registrar without launching Electron's native dialogs.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "electron") {
      return { url: "data:text/javascript,export const dialog = {}, nativeImage = {}", shortCircuit: true };
    }
    if (specifier.startsWith("../services/") && !specifier.endsWith(".ts")) {
      return next(`${specifier}.ts`, context);
    }
    return next(specifier, context);
  },
});
const { registerEmployeesIpc } = await import("../electron/main/ipc/employees-ipc.ts");
hooks.deregister();

function groupHandler(channel = IPC.invoke.groupSend, getHost = () => null) {
  const handlers = new Map();
  registerEmployeesIpc({
    getHost,
    registrar: { handle: (name, handler) => handlers.set(name, handler) },
    groupOrchestrator: { send: async (input) => input },
  });
  return handlers.get(channel);
}

test("group decision IPC checks the session and returns only explicit user decisions", async () => {
  const decisions = groupHandler(IPC.invoke.groupDecisions, () => ({ call: async (method, params) => {
    assert.equal(method, "search.group");
    assert.equal(params.sessionId, "team");
    assert.equal(params.decisions, true);
    return { hits: [
      { messageId: "1", role: "assistant", snippet: "Decision: vendor: demo" },
      { messageId: "2", role: "user", snippet: "Decision: framework: React" },
      { messageId: "3", role: "user", snippet: "Decision: framework: Vue" },
    ] };
  } }));
  await assert.rejects(decisions({ sessionId: " " }), { errorCode: "INVALID_ARGUMENT" });
  assert.deepEqual(await decisions({ sessionId: "team" }), [{ messageId: "2", text: "framework: React" }]);
});

const image = { name: "image.png", path: "/repo/image.png", kind: "image", mimeType: "image/png", localReference: "selected" };

test("group IPC forwards structured image metadata for sends, image-only input and edits", async () => {
  const send = groupHandler();
  for (const text of ["@林澈 review", ""]) {
    const payload = { sessionId: "group", text, attachments: [image] };
    const request = await send(payload);
    assert.deepEqual(request.attachments, [image]);
    assert.equal(request.text, text);
  }
  const replay = { ...image, path: "attachments/" + "a".repeat(64), inlinePath: "@/repo/image.png" };
  delete replay.localReference;
  const edit = await send({ sessionId: "group", text: "review", attachments: [replay], truncateFromMessageId: "user" });
  assert.equal(edit.truncateFromMessageId, "user");
  assert.deepEqual(edit.attachments, [replay]);
});

test("group IPC rejects empty sends and malformed attachment lists", async () => {
  const send = groupHandler();
  await assert.rejects(send({ sessionId: "group", text: "", attachments: [] }), { errorCode: "INVALID_ARGUMENT" });
  for (const attachments of ["bad", [null], [{ ...image, path: "" }], [{ ...image, kind: "session" }], [{ ...image, localReference: 1 }]]) {
    await assert.rejects(send({ sessionId: "group", text: "review", attachments }), { errorCode: "INVALID_ARGUMENT" });
  }
});

test("group IPC accepts literal quotes without allowing a file path on them", async () => {
  const send = groupHandler();
  const quote = { kind: "quote", path: "", name: "Quote", text: "@all /skill:old" };
  const payload = { sessionId: "group", text: "explain", attachments: [quote, image] };
  assert.deepEqual((await send(payload)).attachments, [quote, image]);
  await assert.rejects(send({ ...payload, text: "", attachments: [quote] }), { errorCode: "INVALID_ARGUMENT" });
  await assert.rejects(send({ ...payload, attachments: [{ ...quote, path: "secret" }] }), { errorCode: "INVALID_ARGUMENT" });
});
