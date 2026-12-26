// Local scripted provider, production agent loop and real Host. No live API.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopAgentRuntime } from "../packages/agent-runtime/dist/runtime.js";
import { PROTOCOL_VERSION } from "../packages/shared/dist/protocol.js";
import { Host, resolveHostBinary } from "./e2e/host.mjs";
import { createSession, configureSession, beginTurn, endTurn } from "./e2e/session.mjs";

const scratch = await mkdtemp(join(tmpdir(), "pi-edit-recovery-"));
const workspace = join(scratch, "workspace");
await mkdir(workspace);
let respond;
const requests = [];
const server = createServer(async (req, res) => {
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push(body);
    const calls = respond(body);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const delta = (value, finish = null) => res.write(`data: ${JSON.stringify({
      id: `fixture-${requests.length}`, object: "chat.completion.chunk", created: 1,
      model: body.model, choices: [{ index: 0, delta: value, finish_reason: finish }],
    })}\n\n`);
    if (calls) {
      delta({ role: "assistant", tool_calls: calls.map((call, index) => ({
        index, id: call.id, type: "function",
        function: { name: call.name, arguments: JSON.stringify(call.arguments) },
      })) });
      delta({}, "tool_calls");
    } else {
      delta({ role: "assistant", content: "batch-complete" });
      delta({}, "stop");
    }
    res.end("data: [DONE]\n\n");
  } catch (error) {
    res.writeHead(500);
    res.end(String(error));
  }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const host = new Host(resolveHostBinary(), join(scratch, "data"));
let runtime, turnId;
const events = [];
const hostResults = new Map();
const toolMessages = request => request.messages.filter(message => message.role === "tool");
async function runTurn(session, prompt) {
  turnId = await beginTurn(host, session.id);
  const before = requests.length;
  await runtime.prompt(prompt, `fixture-user-${before}`, turnId);
  await endTurn(host, turnId);
  turnId = undefined;
  return requests.slice(before);
}
try {
  await host.start(PROTOCOL_VERSION);
  const session = await createSession(host, workspace, "Edit recovery");
  await configureSession(host, session, "agent", "auto");
  const call = host.call.bind(host);
  host.call = async (method, args, timeout) => {
    if (method !== "tools.execute") return call(method, args, timeout);
    const result = await call(method, args, timeout);
    hostResults.set(args.toolCallId, result);
    return result;
  };
  runtime = new DesktopAgentRuntime({
    host, sessionId: session.id, turnId, mode: "agent", projectPath: workspace,
    provider: {
      id: "fixture", name: "Local fixture", baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      modelId: "fixture", apiKey: "", authKind: "none", apiStyle: "chat_completions",
      supportsReasoning: false, supportedThinkingLevels: ["off"],
    },
    commandShell: { id: "bash", label: "Bash", dialect: "posix", available: true, isDefault: true },
    thinkingLevel: "off", onEvent: envelope => events.push(envelope.event),
  });
  // Recover in a single agent turn even if a strict provider populates both
  // Edit shapes. The third malformed call must reach the model, not the user.
  const target = "recovery.txt";
  await writeFile(join(workspace, target), "keep\nreplace me\n");
  respond = body => {
    const messages = toolMessages(body).filter(m => m.tool_call_id.startsWith("recovery-"));
    const step = messages.length;
    if (step === 0 || step === 4) {
      return [{ id: `recovery-${step}`, name: "Read", arguments: { path: target } }];
    }
    if (step >= 6) return;
    const tag = /recovery\.txt#([0-9A-Fa-f]{4})/.exec(JSON.stringify(messages[0].content))?.[1];
    const args = step < 4
      ? { path: target, tag, ops: "PUT 2:" }
      : { path: target, tag, ops: "", old_string: "replace me", new_string: "recovered" };
    return [{ id: `recovery-${step}`, name: "Edit", arguments: args }];
  };
  const recovered = await runTurn(session, "Correct the fixture without interrupting this turn.");
  assert.equal(recovered.length, 7);
  const recoveryResults = toolMessages(recovered.at(-1)).filter(m => m.tool_call_id.startsWith("recovery-"));
  assert.match(JSON.stringify(recoveryResults[3].content), /Change strategy/);
  assert.equal(hostResults.get("recovery-5")?.ok, true);
  assert.equal(await readFile(join(workspace, target), "utf8"), "keep\nrecovered\n");
  assert.equal(events.some(event => event.type === "error"), false);

  console.log("PASS one prompt, three rejected edits, a fresh Read and a verified replacement");
} finally {
  await runtime?.dispose();
  if (turnId) await endTurn(host, turnId, "error");
  await host.stop();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(scratch, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
}
