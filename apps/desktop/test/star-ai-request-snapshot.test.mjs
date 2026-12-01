import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { summarizeStarAiRequest } from "../electron/main/star-ai-request-snapshot.ts";

const sha256 = text => createHash("sha256").update(text).digest("hex");

test("ordered wire messages match local user/tool text and correlate renamed calls with results", () => {
  const prompt = "开始制作";
  const id = "call_123";
  const name = "mcp__starai__TodoWrite";
  const summary = { total: 7, completed: 1, inProgress: 1, cancelled: 0 };
  const receipt = JSON.stringify({ summary: { ...summary, secret: "never-print-extra" }, text: "never-print-checklist" });
  const capture = summarizeStarAiRequest({
    stream: true,
    messages: [
      { role: "user", content: prompt },
      { role: "assistant", content: null, tool_calls: [{ id, function: { name, arguments: "never-print-arguments" } }] },
      { role: "tool", name, tool_call_id: id, content: [{ type: "text", text: receipt }] },
    ],
    tools: [{ type: "function", function: { name, description: "never-print-schema" } }],
  });
  assert.equal(capture.stream, true);
  assert.equal(capture.toolCount, 1);
  assert.equal(capture.messageCount, 3);
  assert.deepEqual(capture.messages.map(m => [m.index, m.role]), [[0, "user"], [1, "assistant"], [2, "tool"]]);
  assert.deepEqual(capture.messages[0].parts, [{ type: "text", bytes: 12, sha256: sha256(prompt) }]);
  assert.deepEqual(capture.messages[1].toolCalls, [{ name, idSha256: sha256(id) }]);
  assert.equal(capture.messages[2].toolCallIdSha256, sha256(id));
  assert.deepEqual(capture.messages[2].parts, [{ type: "text", bytes: Buffer.byteLength(receipt), sha256: sha256(receipt) }]);
  assert.deepEqual(capture.messages[2].todoSummary, summary);
  assert.doesNotMatch(JSON.stringify(capture), /never-print|开始制作|call_123/);
});

test("credentials, filenames, source code, private reasoning, media and untrusted identifiers never appear as text", () => {
  const secret = "sk-sensitive-canary-key-for-test";
  const privateText = "private assistant canary";
  const script = "fetch('https://private.example'); /* file contents */";
  const media = "data:image/png;base64,QUJDREVGR0g=";
  const snapshot = summarizeStarAiRequest({
    messages: [
      { role: "system", content: [{ type: "text", text: privateText }] },
      { role: "developer", content: privateText },
      { role: "user", content: [
        { type: "input_text", text: secret }, { type: "thinking", thinking: privateText },
        { type: "image_url", image_url: { url: media } }, { type: secret, text: secret },
        { type: "text", text: media },
      ] },
      { role: "assistant", reasoning_content: privateText, content: privateText, tool_calls: [
        { id: secret, function: { name: secret, arguments: script } },
      ] },
      { role: "tool", tool_call_id: secret, name: "mcp__starai__" + secret, content: script },
      { role: secret, content: privateText },
      { role: "tool", tool_call_id: "read-cover", content: [
        { type: "text", text: "Image attached." },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJDREVGR0g=" } },
      ] },
    ],
    headers: { authorization: secret }, metadata: { user_id: secret }, tools: [{ description: script }],
  });
  const serialized = JSON.stringify(snapshot);
  for (const value of [secret, privateText, sha256(privateText), media, sha256(media), "QUJDREVGR0g=", script]) {
    assert.ok(!serialized.includes(value), value);
  }
  assert.deepEqual(snapshot.messages[2].parts.slice(1), [
    { type: "other" }, { type: "image_url" }, { type: "other" }, { type: "media" },
  ]);
  assert.equal(snapshot.messages[3].toolCalls[0].name, "other");
  assert.equal(snapshot.messages[4].toolCallIdSha256, snapshot.messages[3].toolCalls[0].idSha256);
  assert.equal(snapshot.messages[5].role, "other");
  assert.deepEqual(snapshot.messages[6].parts.map(part => part.type), ["text", "image"]);
  assert.deepEqual(snapshot.messages[6].parts[1], { type: "image" });
});

test("a large request keeps total counts and the final turn with bounded output", () => {
  const messages = Array.from({ length: 180 }, () => ({ role: "user", content: "early" }));
  const parts = Array.from({ length: 300 }, () => ({ type: "text", text: "x" }));
  const calls = Array.from({ length: 300 }, () => ({ id: "x".repeat(300), function: { name: "Read" } }));
  const large = "界".repeat(1_000_000);
  messages.push({ role: "assistant", content: parts, tool_calls: calls }, { role: "tool", content: large });
  const capture = summarizeStarAiRequest({ messages, tools: Array(1000).fill({}) });
  assert.equal(capture.messageCount, 182);
  assert.equal(capture.toolCount, 1000);
  assert.ok(capture.messages.length < capture.messageCount);
  assert.deepEqual(capture.messages.slice(-2).map(m => m.index), [180, 181]);
  const assistant = capture.messages.at(-2);
  assert.equal(assistant.partCount, 300);
  assert.ok(assistant.parts.length < assistant.partCount);
  assert.equal(assistant.toolCallCount, 300);
  assert.ok(assistant.toolCalls.length < assistant.toolCallCount);
  assert.equal(assistant.toolCalls[0].idSha256, undefined);
  assert.deepEqual(capture.messages.at(-1).parts, [{ type: "text", bytes: 3_000_000 }]);
});

test("only numeric counts from a correlated TodoWrite receipt are retained", () => {
  const receipt = s => ({ role: "tool", tool_call_id: "todo", content: JSON.stringify({ summary: s }) });
  const valid = { completed: 2, inProgress: 1, cancelled: 0, total: 4 };
  const capture = summarizeStarAiRequest({ messages: [
    receipt(valid),
    { role: "assistant", tool_calls: [{ id: "todo", function: { name: "TodoWrite" } }] },
    receipt({ ...valid, inProgress: "private" }),
    receipt({ ...valid, completed: -1 }),
    { role: "tool", tool_call_id: "todo", content: "{" },
    receipt(valid),
  ] });
  assert.deepEqual(capture.messages.map(m => m.todoSummary),
    [undefined, undefined, undefined, undefined, undefined, valid]);
  assert.doesNotMatch(JSON.stringify(capture), /private/);
});

test("the text hash budget prioritizes recent receipts while preserving wire order", () => {
  const text = "界".repeat(400_000);
  const snapshot = summarizeStarAiRequest({ messages: [
    { role: "user", content: text },
    { role: "tool", content: text },
    { role: "tool", content: "final receipt" },
  ] });
  assert.deepEqual(snapshot.messages.map(m => m.index), [0, 1, 2]);
  assert.deepEqual(snapshot.messages.map(m => m.parts[0].sha256),
    [undefined, sha256(text), sha256("final receipt")]);
  assert.equal(snapshot.messages[0].parts[0].bytes, Buffer.byteLength(text));
});
